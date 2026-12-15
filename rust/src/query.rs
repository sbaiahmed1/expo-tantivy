//! Builds a tantivy query from the search options JS passes in.
//!
//! The query text is split into words. Every word must match in at least one of the searched
//! fields (AND across words, OR across fields). Each word matches exactly (scored with BM25),
//! with typos when fuzzy is on, and the last word also as a prefix when prefix is on, so
//! search-as-you-type works.

use std::collections::HashMap;
use std::ops::Bound;

use tantivy::query::{
    AllQuery, BooleanQuery, BoostQuery, ConstScoreQuery, FuzzyTermQuery, Occur, Query, RangeQuery,
    TermQuery,
};
use tantivy::schema::{Field, IndexRecordOption};
use tantivy::tokenizer::TextAnalyzer;
use tantivy::{DateTime, Index, Term};

use crate::error::SearchError;
use crate::schema::{query_word_analyzer, FieldInfo, FieldKind};

/// How many typos a word may have and still match.
#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Enum)]
pub enum Fuzzy {
    /// Exact words only.
    Off,
    /// No typo for words up to 3 letters, one from 4 letters, two from 8 letters.
    Auto,
    /// The same number of typos (0 to 2) for every word.
    Distance { max_typos: u8 },
}

/// Narrows the results without changing their score.
#[derive(Debug, Clone, uniffi::Enum)]
pub enum Filter {
    /// An id or keyword field equals this value exactly.
    Equals { field: String, value: String },
    /// A bool field is true or false.
    BoolEquals { field: String, value: bool },
    /// A number or date field lies between min and max, both included. Dates are milliseconds
    /// since 1970 and are compared to the second. Leave one end out for an open range.
    Range {
        field: String,
        min: Option<f64>,
        max: Option<f64>,
    },
}

/// One word of the query, kept for highlighting after the search.
#[derive(Debug, Clone)]
pub(crate) struct PlannedWord {
    /// The word as typed.
    pub original: String,
    /// The word lowercased with accents removed.
    pub folded: String,
    /// The typo setting; each field's budget comes from its own form of the word (see `typos_for`).
    pub fuzzy: Fuzzy,
    pub prefix: bool,
    /// The word as each searched field analyzes it (stemmed when the field has a language).
    pub tokens: HashMap<Field, String>,
}

pub(crate) struct Plan {
    pub query: Box<dyn Query>,
    pub words: Vec<PlannedWord>,
}

/// Fuzzy matches score a flat amount, so this keeps a typo below an exact match of the same word.
const FUZZY_WEIGHT: f32 = 0.5;
/// A prefix of one letter would expand to most of the dictionary; start at two.
const MIN_PREFIX_CHARS: usize = 2;

/// The beginnings of `word` that a stem could be: at least 3 letters and at most 3 letters short.
pub(crate) fn shorter_stems(word: &str) -> Vec<String> {
    let chars: Vec<char> = word.chars().collect();
    let n = chars.len();
    let from = n.saturating_sub(STEM_SLACK).max(MIN_STEM_CHARS);
    (from..n).map(|len| chars[..len].iter().collect()).collect()
}

pub(crate) fn is_shorter_stem(token: &str, word: &str) -> bool {
    let (t, w) = (token.chars().count(), word.chars().count());
    t < w && t >= MIN_STEM_CHARS && w - t <= STEM_SLACK && word.starts_with(token)
}

const MIN_STEM_CHARS: usize = 3;
const STEM_SLACK: usize = 3;

/// The typos allowed for `word`. Called with the analyzed token, so a stemmed field budgets by the
/// stem: "meetings" is searched as "meet", which gets 1 typo, not the 2 its 8 letters would get.
pub(crate) fn typos_for(fuzzy: Fuzzy, word: &str) -> u8 {
    let len = word.chars().count();
    match fuzzy {
        Fuzzy::Off => 0,
        Fuzzy::Auto => match len {
            0..=3 => 0,
            4..=7 => 1,
            _ => 2,
        },
        Fuzzy::Distance { max_typos } => max_typos.min(2).min(len.saturating_sub(1) as u8),
    }
}

fn first_token(analyzer: &mut TextAnalyzer, text: &str) -> Option<String> {
    let mut stream = analyzer.token_stream(text);
    if stream.advance() {
        Some(stream.token().text.clone())
    } else {
        None
    }
}

fn field<'a>(fields: &'a [FieldInfo], name: &str) -> Result<&'a FieldInfo, SearchError> {
    fields
        .iter()
        .find(|f| f.name == name)
        .ok_or_else(|| SearchError::query(format!("unknown field \"{name}\"")))
}

/// Which fields the text query runs against: the ones named, or every text field.
pub(crate) fn search_fields<'a>(
    fields: &'a [FieldInfo],
    names: Option<&[String]>,
) -> Result<Vec<&'a FieldInfo>, SearchError> {
    match names {
        Some(names) if !names.is_empty() => names
            .iter()
            .map(|n| {
                let f = field(fields, n)?;
                if f.kind != FieldKind::Text {
                    return Err(SearchError::query(format!(
                        "\"{n}\" is not a text field; use a filter instead"
                    )));
                }
                Ok(f)
            })
            .collect(),
        _ => Ok(fields
            .iter()
            .filter(|f| f.kind == FieldKind::Text)
            .collect()),
    }
}

pub(crate) fn build(
    index: &Index,
    fields: &[FieldInfo],
    text: &str,
    field_names: Option<&[String]>,
    fuzzy: Fuzzy,
    prefix: bool,
    filters: &[Filter],
) -> Result<Plan, SearchError> {
    let searched = search_fields(fields, field_names)?;
    let mut analyzers: Vec<(&FieldInfo, TextAnalyzer)> = searched
        .iter()
        .map(|f| Ok((*f, index.tokenizer_for_field(f.field)?)))
        .collect::<Result<_, SearchError>>()?;

    // Split the query into words, keeping each word's original spelling for the field analyzers.
    let mut splitter = query_word_analyzer();
    let mut raw_words: Vec<(String, String)> = Vec::new();
    {
        let mut stream = splitter.token_stream(text);
        while stream.advance() {
            let t = stream.token();
            raw_words.push((text[t.offset_from..t.offset_to].to_string(), t.text.clone()));
        }
    }
    if !raw_words.is_empty() && analyzers.is_empty() {
        return Err(SearchError::query("the index has no text fields to search"));
    }

    let mut words = Vec::with_capacity(raw_words.len());
    let mut clauses: Vec<(Occur, Box<dyn Query>)> = Vec::new();
    let last = raw_words.len().saturating_sub(1);

    for (i, (original, folded)) in raw_words.iter().enumerate() {
        let is_prefix = prefix && i == last && folded.chars().count() >= MIN_PREFIX_CHARS;
        let mut tokens = HashMap::new();
        let mut alternatives: Vec<Box<dyn Query>> = Vec::new();

        for (info, analyzer) in analyzers.iter_mut() {
            let Some(token) = first_token(analyzer, original) else {
                continue;
            };
            let term = Term::from_field_text(info.field, &token);
            let max_typos = typos_for(fuzzy, &token);
            alternatives.push(Box::new(BoostQuery::new(
                Box::new(TermQuery::new(term.clone(), IndexRecordOption::WithFreqs)),
                info.boost,
            )));
            if max_typos > 0 {
                alternatives.push(Box::new(BoostQuery::new(
                    Box::new(FuzzyTermQuery::new(term.clone(), max_typos, true)),
                    info.boost * FUZZY_WEIGHT,
                )));
            }
            // The typed word against the unstemmed words, budgeted by its own length: catches
            // typos that change the stem, which the stem-to-stem match above misses.
            if let Some(w) = info.full_words {
                let word_typos = typos_for(fuzzy, folded);
                if word_typos > 0 {
                    alternatives.push(Box::new(BoostQuery::new(
                        Box::new(FuzzyTermQuery::new(
                            Term::from_field_text(w, folded),
                            word_typos,
                            true,
                        )),
                        info.boost * FUZZY_WEIGHT,
                    )));
                }
            }
            if is_prefix {
                let mut prefixes = vec![token.clone()];
                if *folded != token {
                    prefixes.push(folded.clone());
                }
                for p in prefixes {
                    alternatives.push(Box::new(BoostQuery::new(
                        Box::new(FuzzyTermQuery::new_prefix(
                            Term::from_field_text(info.field, &p),
                            0,
                            true,
                        )),
                        info.boost * FUZZY_WEIGHT,
                    )));
                }
                // A half-typed word can be longer than the stem it is heading for: "runni" is on
                // its way to "running", which is indexed as "run". So also match stems that the
                // typed word starts with, a few letters short of it.
                if info.stemmed {
                    for stem in shorter_stems(folded) {
                        alternatives.push(Box::new(BoostQuery::new(
                            Box::new(TermQuery::new(
                                Term::from_field_text(info.field, &stem),
                                IndexRecordOption::WithFreqs,
                            )),
                            info.boost * FUZZY_WEIGHT * 0.5,
                        )));
                    }
                }
            }
            tokens.insert(info.field, token);
        }

        if alternatives.is_empty() {
            continue; // the word was dropped by every analyzer, for example a 50-letter string
        }
        clauses.push((Occur::Must, Box::new(BooleanQuery::union(alternatives))));
        words.push(PlannedWord {
            original: original.clone(),
            folded: folded.clone(),
            fuzzy,
            prefix: is_prefix,
            tokens,
        });
    }

    for f in filters {
        // A score of 0 keeps filters from changing the ranking.
        clauses.push((
            Occur::Must,
            Box::new(ConstScoreQuery::new(filter_query(fields, f)?, 0.0)),
        ));
    }

    let query: Box<dyn Query> = if clauses.is_empty() {
        Box::new(AllQuery)
    } else {
        Box::new(BooleanQuery::new(clauses))
    };
    Ok(Plan { query, words })
}

fn filter_query(fields: &[FieldInfo], filter: &Filter) -> Result<Box<dyn Query>, SearchError> {
    match filter {
        Filter::Equals { field: name, value } => {
            let f = field(fields, name)?;
            if !matches!(f.kind, FieldKind::Id | FieldKind::Keyword) {
                return Err(SearchError::query(format!(
                    "Equals needs an id or keyword field; \"{name}\" is not one"
                )));
            }
            Ok(Box::new(TermQuery::new(
                Term::from_field_text(f.field, value),
                IndexRecordOption::Basic,
            )))
        }
        Filter::BoolEquals { field: name, value } => {
            let f = field(fields, name)?;
            if f.kind != FieldKind::Bool {
                return Err(SearchError::query(format!(
                    "BoolEquals needs a bool field; \"{name}\" is not one"
                )));
            }
            Ok(Box::new(TermQuery::new(
                Term::from_field_bool(f.field, *value),
                IndexRecordOption::Basic,
            )))
        }
        Filter::Range {
            field: name,
            min,
            max,
        } => {
            let f = field(fields, name)?;
            if min.is_none() && max.is_none() {
                return Err(SearchError::query(format!(
                    "Range on \"{name}\" needs a min, a max or both"
                )));
            }
            if min.is_some_and(|v| !v.is_finite()) || max.is_some_and(|v| !v.is_finite()) {
                return Err(SearchError::query(format!(
                    "Range on \"{name}\" has a value that is not a number"
                )));
            }
            let term = |v: f64| -> Result<Term, SearchError> {
                match f.kind {
                    FieldKind::Number => Ok(Term::from_field_f64(f.field, v)),
                    FieldKind::Date => Ok(Term::from_field_date_for_search(
                        f.field,
                        DateTime::from_timestamp_millis(v.round() as i64),
                    )),
                    _ => Err(SearchError::query(format!(
                        "Range needs a number or date field; \"{name}\" is not one"
                    ))),
                }
            };
            let lower = match min {
                Some(v) => Bound::Included(term(*v)?),
                None => Bound::Unbounded,
            };
            let upper = match max {
                Some(v) => Bound::Included(term(*v)?),
                None => Bound::Unbounded,
            };
            Ok(Box::new(RangeQuery::new(lower, upper)))
        }
    }
}
