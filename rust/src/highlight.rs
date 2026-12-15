//! Highlights where a hit matched.
//!
//! tantivy's own SnippetGenerator::create only sees exact query terms, so typo and prefix
//! matches would come back without highlights. Instead, this module re-reads the hit's text
//! with the field's analyzer, picks the words that the query actually matched (exactly, with
//! typos or as a prefix), and hands that list to SnippetGenerator::new.

use std::collections::BTreeMap;

use tantivy::snippet::SnippetGenerator;
use tantivy::tokenizer::TextAnalyzer;

use crate::query::{is_shorter_stem, typos_for, PlannedWord};
use crate::schema::{query_word_analyzer, FieldInfo};

/// A stretch of text, counted in UTF-16 code units so JS can slice the string directly.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct TextRange {
    pub start: u32,
    pub end: u32,
}

/// The best passage of one field, with the matched words marked.
#[derive(Debug, Clone, uniffi::Record)]
pub struct Highlight {
    pub field: String,
    pub fragment: String,
    pub ranges: Vec<TextRange>,
}

/// Optimal string alignment distance (Levenshtein with adjacent swaps costing 1), the same
/// measure tantivy uses for fuzzy terms. Stops early once the distance passes `max`.
fn typo_distance(a: &str, b: &str, max: u8) -> u8 {
    let a: Vec<char> = a.chars().collect();
    let b: Vec<char> = b.chars().collect();
    let max = max as usize;
    if a.len().abs_diff(b.len()) > max {
        return (max + 1) as u8;
    }
    let mut prev2 = vec![0usize; b.len() + 1];
    let mut prev: Vec<usize> = (0..=b.len()).collect();
    let mut cur = vec![0usize; b.len() + 1];
    for i in 1..=a.len() {
        cur[0] = i;
        let mut row_min = cur[0];
        for j in 1..=b.len() {
            let cost = usize::from(a[i - 1] != b[j - 1]);
            let mut d = (prev[j] + 1).min(cur[j - 1] + 1).min(prev[j - 1] + cost);
            if i > 1 && j > 1 && a[i - 1] == b[j - 2] && a[i - 2] == b[j - 1] {
                d = d.min(prev2[j - 2] + 1);
            }
            cur[j] = d;
            row_min = row_min.min(d);
        }
        if row_min > max {
            return (max + 1) as u8;
        }
        std::mem::swap(&mut prev2, &mut prev);
        std::mem::swap(&mut prev, &mut cur);
    }
    prev[b.len()].min(max + 1) as u8
}

/// Each query word as this field analyzes it. A field that was not searched still gets its own
/// form of the words, so it can be highlighted too.
fn field_tokens(
    analyzer: &TextAnalyzer,
    info: &FieldInfo,
    words: &[PlannedWord],
) -> Vec<Option<String>> {
    let mut a = analyzer.clone();
    words
        .iter()
        .map(|w| {
            w.tokens.get(&info.field).cloned().or_else(|| {
                let mut s = a.token_stream(&w.original);
                s.advance().then(|| s.token().text.clone())
            })
        })
        .collect()
}

fn matches(token: &str, info: &FieldInfo, words: &[PlannedWord], forms: &[Option<String>]) -> bool {
    words.iter().zip(forms).any(|(w, q)| {
        let Some(q) = q else { return false };
        let max_typos = typos_for(w.fuzzy, q);
        token == q
            || (max_typos > 0 && typo_distance(token, q, max_typos) <= max_typos)
            || (w.prefix
                && (token.starts_with(q.as_str())
                    || token.starts_with(w.folded.as_str())
                    || (info.stemmed && is_shorter_stem(token, &w.folded))))
    })
}

/// A typo match of the typed word against a word as written, as the full-word copy matches it.
fn matches_whole(word: &str, words: &[PlannedWord]) -> bool {
    words.iter().any(|w| {
        let max_typos = typos_for(w.fuzzy, &w.folded);
        max_typos > 0 && typo_distance(word, &w.folded, max_typos) <= max_typos
    })
}

fn utf16_offset(s: &str, byte: usize) -> u32 {
    s[..byte].encode_utf16().count() as u32
}

pub(crate) fn highlight(
    text: &str,
    info: &FieldInfo,
    analyzer: &TextAnalyzer,
    words: &[PlannedWord],
    max_chars: usize,
) -> Option<Highlight> {
    if text.is_empty() || words.is_empty() {
        return None;
    }
    let forms = field_tokens(analyzer, info, words);
    let mut matched: BTreeMap<String, f32> = BTreeMap::new();
    let mut a = analyzer.clone();
    let mut stream = a.token_stream(text);
    // With a full-word copy, also read the text unstemmed. Both analyzers split words the same
    // way and the stemmer drops none, so the two streams stay in step.
    let mut plain = info.full_words.map(|_| query_word_analyzer());
    let mut plain_stream = plain.as_mut().map(|p| p.token_stream(text));
    while stream.advance() {
        let t = &stream.token().text;
        let whole = plain_stream
            .as_mut()
            .and_then(|p| p.advance().then(|| p.token().text.clone()));
        if matched.contains_key(t) {
            continue;
        }
        if matches(t, info, words, &forms) || whole.is_some_and(|u| matches_whole(&u, words)) {
            matched.insert(t.clone(), 1.0);
        }
    }
    if matched.is_empty() {
        return None;
    }
    let generator = SnippetGenerator::new(matched, analyzer.clone(), info.field, max_chars);
    let snippet = generator.snippet(text);
    if snippet.is_empty() {
        return None;
    }
    let fragment = snippet.fragment().to_string();
    let ranges = snippet
        .highlighted()
        .iter()
        .map(|r| TextRange {
            start: utf16_offset(&fragment, r.start),
            end: utf16_offset(&fragment, r.end),
        })
        .collect();
    Some(Highlight {
        field: info.name.clone(),
        fragment,
        ranges,
    })
}

#[cfg(test)]
mod tests {
    use super::typo_distance;

    #[test]
    fn distance() {
        assert_eq!(typo_distance("search", "search", 2), 0);
        assert_eq!(typo_distance("serach", "search", 2), 1); // swap
        assert_eq!(typo_distance("seach", "search", 2), 1); // missing letter
        assert_eq!(typo_distance("sarch", "search", 1), 1);
        assert_eq!(typo_distance("banana", "search", 2), 3); // capped at max + 1
        assert_eq!(typo_distance("café", "cafe", 1), 1);
    }
}
