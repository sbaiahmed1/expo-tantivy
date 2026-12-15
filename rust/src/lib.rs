//! expo-tantivy: on-device full-text search for Expo apps.
//!
//! This crate is the Rust core. UniFFI generates Swift and Kotlin bindings from it, and the
//! Expo module wraps those in a JS API. Every method is synchronous; the Expo layer runs them
//! with AsyncFunction so they stay off the JS thread.

mod doc;
mod error;
mod highlight;
mod query;
mod schema;

use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Instant;

use tantivy::collector::{Count, TopDocs};
use tantivy::directory::MmapDirectory;
use tantivy::{Index, IndexReader, IndexWriter, ReloadPolicy, TantivyDocument, Term};

pub use error::SearchError;
pub use highlight::{Highlight, TextRange};
pub use query::{Filter, Fuzzy};
pub use schema::{FieldDef, FieldKind};

use schema::FieldInfo;

uniffi::setup_scaffolding!();

/// One writer thread with this much memory. tantivy needs at least 15 MB per thread.
const WRITER_MEMORY_BYTES: usize = 20_000_000;
const MAX_LIMIT: u32 = 1_000;
const DEFAULT_HIGHLIGHT_CHARS: u32 = 160;

/// Which fields to highlight and how long each passage may be.
#[derive(Debug, Clone, uniffi::Record)]
pub struct HighlightOptions {
    /// Text fields to highlight. They must be stored.
    pub fields: Vec<String>,
    /// Longest passage, in characters. Defaults to 160.
    pub max_chars: Option<u32>,
}

#[derive(Debug, Clone, uniffi::Record)]
pub struct SearchOptions {
    /// What the user typed. An empty string returns every document that passes the filters.
    pub query: String,
    /// Text fields to search. None or empty searches every text field.
    pub fields: Option<Vec<String>>,
    pub fuzzy: Fuzzy,
    /// Treat the last word as the start of a word, for search as you type.
    pub prefix: bool,
    /// Results per page, 1 to 1000.
    pub limit: u32,
    pub offset: u32,
    pub filters: Vec<Filter>,
    pub highlight: Option<HighlightOptions>,
}

#[derive(Debug, Clone, uniffi::Record)]
pub struct Hit {
    pub id: String,
    pub score: f32,
    /// The stored fields as a JSON object. Dates come back as milliseconds since 1970.
    pub doc_json: String,
    pub highlights: Vec<Highlight>,
}

#[derive(Debug, Clone, uniffi::Record)]
pub struct SearchResult {
    pub hits: Vec<Hit>,
    /// How many documents matched in all, not just on this page.
    pub total: u64,
    pub took_ms: f64,
}

/// An open search index stored in one folder.
///
/// Changes from `upsert`, `delete` and `clear` are invisible to `search` until `commit`.
/// Only one open index may write to a folder at a time; opening it twice gives `Locked`.
#[derive(uniffi::Object)]
pub struct TantivyIndex {
    index: Index,
    reader: IndexReader,
    writer: Mutex<Option<IndexWriter>>,
    fields: Vec<FieldInfo>,
    id_field: tantivy::schema::Field,
    id_name: String,
}

impl TantivyIndex {
    fn with_writer<T>(
        &self,
        f: impl FnOnce(&mut IndexWriter) -> Result<T, SearchError>,
    ) -> Result<T, SearchError> {
        let mut guard = self.writer.lock()?;
        let writer = guard.as_mut().ok_or(SearchError::Closed)?;
        f(writer)
    }

    fn info(&self, name: &str) -> Result<&FieldInfo, SearchError> {
        self.fields
            .iter()
            .find(|f| f.name == name)
            .ok_or_else(|| SearchError::query(format!("unknown field \"{name}\"")))
    }
}

#[uniffi::export]
impl TantivyIndex {
    /// Opens the index in `path`, creating the folder and an empty index if needed. When an index
    /// already exists there, `fields` must describe the same schema it was created with (boosts
    /// may change freely).
    #[uniffi::constructor]
    pub fn open(path: String, fields: Vec<FieldDef>) -> Result<Arc<Self>, SearchError> {
        let built = schema::build(&fields)?;
        let dir_path = PathBuf::from(&path);
        std::fs::create_dir_all(&dir_path)?;
        let dir = MmapDirectory::open(&dir_path).map_err(|e| SearchError::Io {
            detail: e.to_string(),
        })?;

        let exists = Index::exists(&dir).map_err(|e| SearchError::Io {
            detail: e.to_string(),
        })?;
        let index = if exists {
            let index = Index::open(dir)?;
            if index.schema() != built.schema {
                return Err(SearchError::SchemaMismatch {
                    detail: "the field names, kinds, stored flags, languages or fullWordTypos differ; delete the folder or use a new path to rebuild".into(),
                });
            }
            index
        } else {
            Index::create(dir, built.schema.clone(), tantivy::IndexSettings::default())?
        };
        schema::register_analyzers(&index);

        let writer: IndexWriter = index.writer_with_num_threads(1, WRITER_MEMORY_BYTES)?;
        let reader = index
            .reader_builder()
            .reload_policy(ReloadPolicy::Manual)
            .try_into()?;
        let id_name = built
            .fields
            .iter()
            .find(|f| f.field == built.id)
            .map(|f| f.name.clone())
            .unwrap_or_default();

        Ok(Arc::new(TantivyIndex {
            index,
            reader,
            writer: Mutex::new(Some(writer)),
            fields: built.fields,
            id_field: built.id,
            id_name,
        }))
    }

    /// Adds documents, replacing any document that has the same id. `docs_json` is one JSON object
    /// or an array of them. Keys that are not fields are ignored. Returns how many were queued.
    pub fn upsert(&self, docs_json: String) -> Result<u32, SearchError> {
        let objects = doc::parse_many(&docs_json)?;
        // Convert everything first, so one bad document leaves the batch untouched.
        let prepared = objects
            .iter()
            .enumerate()
            .map(|(i, o)| {
                let id = doc::id_of(o, &self.id_name).map_err(|e| prefix_item(i, e))?;
                let d = doc::to_tantivy(o, &self.fields).map_err(|e| prefix_item(i, e))?;
                Ok((id, d))
            })
            .collect::<Result<Vec<_>, SearchError>>()?;
        self.with_writer(|w| {
            for (id, d) in prepared {
                w.delete_term(Term::from_field_text(self.id_field, &id));
                w.add_document(d)?;
            }
            Ok(objects.len() as u32)
        })
    }

    /// Removes the documents with these ids.
    pub fn delete(&self, ids: Vec<String>) -> Result<(), SearchError> {
        self.with_writer(|w| {
            for id in &ids {
                w.delete_term(Term::from_field_text(self.id_field, id));
            }
            Ok(())
        })
    }

    /// Removes every document.
    pub fn clear(&self) -> Result<(), SearchError> {
        self.with_writer(|w| {
            w.delete_all_documents()?;
            Ok(())
        })
    }

    /// Saves pending changes to disk and makes them visible to search.
    pub fn commit(&self) -> Result<(), SearchError> {
        self.with_writer(|w| {
            w.commit()?;
            Ok(())
        })?;
        self.reader.reload()?;
        Ok(())
    }

    /// Drops changes made since the last commit.
    pub fn rollback(&self) -> Result<(), SearchError> {
        self.with_writer(|w| {
            w.rollback()?;
            Ok(())
        })
    }

    /// How many documents search can see (that is, as of the last commit).
    pub fn num_docs(&self) -> u64 {
        self.reader.searcher().num_docs()
    }

    pub fn search(&self, options: SearchOptions) -> Result<SearchResult, SearchError> {
        let started = Instant::now();
        if options.limit == 0 || options.limit > MAX_LIMIT {
            return Err(SearchError::query(format!(
                "limit must be 1 to {MAX_LIMIT}"
            )));
        }
        let plan = query::build(
            &self.index,
            &self.fields,
            &options.query,
            options.fields.as_deref(),
            options.fuzzy,
            options.prefix,
            &options.filters,
        )?;

        // Check highlight fields before searching, so a typo fails fast.
        let highlight_fields: Vec<(&FieldInfo, tantivy::tokenizer::TextAnalyzer)> =
            match &options.highlight {
                Some(h) => h
                    .fields
                    .iter()
                    .map(|n| {
                        let info = self.info(n)?;
                        if info.kind != FieldKind::Text || !info.stored {
                            return Err(SearchError::query(format!(
                                "\"{n}\" must be a stored text field to highlight"
                            )));
                        }
                        Ok((info, self.index.tokenizer_for_field(info.field)?))
                    })
                    .collect::<Result<_, SearchError>>()?,
                None => vec![],
            };
        let max_chars = options
            .highlight
            .as_ref()
            .and_then(|h| h.max_chars)
            .unwrap_or(DEFAULT_HIGHLIGHT_CHARS)
            .max(20) as usize;

        let searcher = self.reader.searcher();
        let collector = (
            TopDocs::with_limit(options.limit as usize)
                .and_offset(options.offset as usize)
                .order_by_score(),
            Count,
        );
        let (top, total) = searcher.search(&*plan.query, &collector)?;

        let mut hits = Vec::with_capacity(top.len());
        for (score, address) in top {
            let stored: TantivyDocument = searcher.doc(address)?;
            let json = doc::to_json(&stored, &self.fields);
            let id = json
                .get(&self.id_name)
                .and_then(|v| v.as_str())
                .unwrap_or_default()
                .to_string();
            let highlights = highlight_fields
                .iter()
                .filter_map(|(info, analyzer)| {
                    highlight::highlight(
                        &doc::text_of(&stored, info),
                        info,
                        analyzer,
                        &plan.words,
                        max_chars,
                    )
                })
                .collect();
            hits.push(Hit {
                id,
                score,
                doc_json: serde_json::Value::Object(json).to_string(),
                highlights,
            });
        }

        Ok(SearchResult {
            hits,
            total: total as u64,
            took_ms: started.elapsed().as_secs_f64() * 1000.0,
        })
    }

    /// Waits for background merges to finish and releases the folder's write lock. The index can
    /// still be searched afterwards, but every write gives `Closed`. Safe to call twice. (Not
    /// named `close`, because Kotlin objects already have a close() that frees the object.)
    pub fn close_writer(&self) -> Result<(), SearchError> {
        let writer = self.writer.lock()?.take();
        if let Some(w) = writer {
            w.wait_merging_threads()?;
        }
        Ok(())
    }
}

fn prefix_item(i: usize, e: SearchError) -> SearchError {
    match e {
        SearchError::InvalidDocument { detail } => {
            SearchError::doc(format!("item {i}: {detail}"))
        }
        other => other,
    }
}

/// The crate and tantivy versions, for bug reports.
#[uniffi::export]
pub fn library_version() -> String {
    format!(
        "expo-tantivy {} (tantivy 0.27.0)",
        env!("CARGO_PKG_VERSION")
    )
}
