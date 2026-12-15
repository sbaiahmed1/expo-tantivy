//! Turns the field list that JS passes in into a tantivy schema and the text analyzers it needs.

use tantivy::schema::{
    DateOptions, DateTimePrecision, Field, IndexRecordOption, NumericOptions, Schema,
    TextFieldIndexing, TextOptions, STORED, STRING,
};
use tantivy::tokenizer::{
    AsciiFoldingFilter, Language, LowerCaser, RemoveLongFilter, SimpleTokenizer, Stemmer,
    TextAnalyzer,
};
use tantivy::Index;

use crate::error::SearchError;

/// What kind of value a field holds. This decides how it is indexed and which filters work on it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Enum)]
pub enum FieldKind {
    /// The document's unique key. Exactly one field must have this kind. Always stored.
    Id,
    /// Full-text: split into words, lowercased, accents folded, optionally stemmed.
    Text,
    /// An exact value such as a tag or a category, for filters. Not split into words.
    Keyword,
    /// A number (stored as a 64-bit float), for range filters.
    Number,
    /// A point in time, passed as milliseconds since 1970, for range filters.
    Date,
    /// true or false, for filters.
    Bool,
}

/// One field of the index, as declared by the app.
#[derive(Debug, Clone, uniffi::Record)]
pub struct FieldDef {
    pub name: String,
    pub kind: FieldKind,
    /// Keep the original value so it comes back with hits and can be highlighted.
    pub stored: bool,
    /// Text fields only: how much a match here counts compared with other fields. Defaults to 1.
    pub boost: Option<f32>,
    /// Text fields only: a stemming language such as "en" or "fr". None means no stemming.
    pub language: Option<String>,
    /// Stemmed text fields only: also index the words unstemmed, so a typo that changes the stem
    /// still matches ("vegtables" stems to "vegtabl", "vegetables" to "veget"). Makes the index
    /// bigger. Defaults to true.
    pub full_word_typos: Option<bool>,
}

/// A field as the rest of the crate sees it.
#[derive(Debug, Clone)]
pub(crate) struct FieldInfo {
    pub name: String,
    pub kind: FieldKind,
    pub field: Field,
    pub stored: bool,
    pub boost: f32,
    /// Text fields with a language: words are reduced to their stem.
    pub stemmed: bool,
    /// The hidden copy of a stemmed field, indexed unstemmed, for typo matching on whole words.
    pub full_words: Option<Field>,
}

pub(crate) struct BuiltSchema {
    pub schema: Schema,
    pub fields: Vec<FieldInfo>,
    pub id: Field,
}

/// Every analyzer name the crate may use, so each can be registered whenever an index opens.
const LANGUAGES: &[(&str, Language)] = &[
    ("ar", Language::Arabic),
    ("da", Language::Danish),
    ("de", Language::German),
    ("el", Language::Greek),
    ("en", Language::English),
    ("es", Language::Spanish),
    ("fi", Language::Finnish),
    ("fr", Language::French),
    ("hu", Language::Hungarian),
    ("it", Language::Italian),
    ("nl", Language::Dutch),
    ("no", Language::Norwegian),
    ("pt", Language::Portuguese),
    ("ro", Language::Romanian),
    ("ru", Language::Russian),
    ("sv", Language::Swedish),
    ("ta", Language::Tamil),
    ("tr", Language::Turkish),
];

pub(crate) const PLAIN_ANALYZER: &str = "et_plain";

fn analyzer_name(language: Option<&str>) -> Result<String, SearchError> {
    match language {
        None => Ok(PLAIN_ANALYZER.to_string()),
        Some(code) => {
            let code = code.to_ascii_lowercase();
            if LANGUAGES.iter().any(|(c, _)| *c == code) {
                Ok(format!("et_{code}"))
            } else {
                let known: Vec<&str> = LANGUAGES.iter().map(|(c, _)| *c).collect();
                Err(SearchError::schema(format!(
                    "unsupported language \"{code}\"; use one of {}",
                    known.join(", ")
                )))
            }
        }
    }
}

/// Words longer than this are dropped; they are almost always junk such as base64 or URLs.
const MAX_TOKEN_LEN: usize = 40;

fn plain_analyzer() -> TextAnalyzer {
    TextAnalyzer::builder(SimpleTokenizer::default())
        .filter(RemoveLongFilter::limit(MAX_TOKEN_LEN))
        .filter(LowerCaser)
        .filter(AsciiFoldingFilter)
        .build()
}

fn stemming_analyzer(language: Language) -> TextAnalyzer {
    // Stem before folding accents: the Snowball stemmers expect words with their accents.
    TextAnalyzer::builder(SimpleTokenizer::default())
        .filter(RemoveLongFilter::limit(MAX_TOKEN_LEN))
        .filter(LowerCaser)
        .filter(Stemmer::new(language))
        .filter(AsciiFoldingFilter)
        .build()
}

pub(crate) fn register_analyzers(index: &Index) {
    let manager = index.tokenizers();
    manager.register(PLAIN_ANALYZER, plain_analyzer());
    for (code, language) in LANGUAGES {
        manager.register(&format!("et_{code}"), stemming_analyzer(*language));
    }
}

/// The analyzer used to split a query into words before each field analyzes them.
pub(crate) fn query_word_analyzer() -> TextAnalyzer {
    plain_analyzer()
}

fn valid_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 64
        && !name.starts_with('_')
        && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
}

pub(crate) fn build(defs: &[FieldDef]) -> Result<BuiltSchema, SearchError> {
    if defs.is_empty() {
        return Err(SearchError::schema("at least one field is needed"));
    }
    let mut builder = Schema::builder();
    let mut fields = Vec::with_capacity(defs.len());
    let mut id = None;

    for def in defs {
        if !valid_name(&def.name) {
            return Err(SearchError::schema(format!(
                "field name \"{}\" must be 1 to 64 letters, digits or underscores and not start with _",
                def.name
            )));
        }
        if fields.iter().any(|f: &FieldInfo| f.name == def.name) {
            return Err(SearchError::schema(format!(
                "field \"{}\" is declared twice",
                def.name
            )));
        }
        if def.kind != FieldKind::Text
            && (def.language.is_some() || def.boost.is_some() || def.full_word_typos.is_some())
        {
            return Err(SearchError::schema(format!(
                "field \"{}\": language, boost and fullWordTypos only apply to text fields",
                def.name
            )));
        }
        let boost = def.boost.unwrap_or(1.0);
        if !(boost.is_finite() && boost > 0.0) {
            return Err(SearchError::schema(format!(
                "field \"{}\": boost must be above 0",
                def.name
            )));
        }

        let stored = def.stored || def.kind == FieldKind::Id;
        let field = match def.kind {
            FieldKind::Id => {
                if id.is_some() {
                    return Err(SearchError::schema("only one field can be the id"));
                }
                let f = builder.add_text_field(&def.name, STRING | STORED);
                id = Some(f);
                f
            }
            FieldKind::Text => {
                let indexing = TextFieldIndexing::default()
                    .set_tokenizer(&analyzer_name(def.language.as_deref())?)
                    .set_index_option(IndexRecordOption::WithFreqsAndPositions);
                let mut opts = TextOptions::default().set_indexing_options(indexing);
                if stored {
                    opts = opts.set_stored();
                }
                builder.add_text_field(&def.name, opts)
            }
            FieldKind::Keyword => {
                let opts = if stored { STRING | STORED } else { STRING };
                builder.add_text_field(&def.name, opts)
            }
            FieldKind::Number => {
                let mut opts = NumericOptions::default().set_indexed().set_fast();
                if stored {
                    opts = opts.set_stored();
                }
                builder.add_f64_field(&def.name, opts)
            }
            FieldKind::Date => {
                let mut opts = DateOptions::default()
                    .set_indexed()
                    .set_fast()
                    .set_precision(DateTimePrecision::Milliseconds);
                if stored {
                    opts = opts.set_stored();
                }
                builder.add_date_field(&def.name, opts)
            }
            FieldKind::Bool => {
                let mut opts = NumericOptions::default().set_indexed();
                if stored {
                    opts = opts.set_stored();
                }
                builder.add_bool_field(&def.name, opts)
            }
        };
        let stemmed = def.kind == FieldKind::Text && def.language.is_some();
        // Doc ids only: fuzzy matches score a flat amount, so frequencies and positions are unused.
        // Names starting with _ are reserved, so this cannot clash with a declared field.
        let full_words = (stemmed && def.full_word_typos.unwrap_or(true)).then(|| {
            let indexing = TextFieldIndexing::default()
                .set_tokenizer(PLAIN_ANALYZER)
                .set_index_option(IndexRecordOption::Basic);
            builder.add_text_field(
                &format!("_w_{}", def.name),
                TextOptions::default().set_indexing_options(indexing),
            )
        });
        fields.push(FieldInfo {
            name: def.name.clone(),
            kind: def.kind,
            field,
            stored,
            boost,
            stemmed,
            full_words,
        });
    }

    let id = id.ok_or_else(|| SearchError::schema("one field must have kind Id"))?;
    Ok(BuiltSchema {
        schema: builder.build(),
        fields,
        id,
    })
}
