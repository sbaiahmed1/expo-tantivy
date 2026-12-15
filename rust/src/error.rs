/// Every failure the module can report. On Swift and Kotlin this becomes a thrown error
/// whose case tells JS what went wrong; the detail is for logs, not for users. (Not named
/// `message`: UniFFI makes each case a Kotlin exception, where that clashes with Throwable.message.)
#[derive(Debug, thiserror::Error, uniffi::Error)]
pub enum SearchError {
    #[error("invalid schema: {detail}")]
    InvalidSchema { detail: String },
    #[error("the index on disk was created with a different schema: {detail}")]
    SchemaMismatch { detail: String },
    #[error("invalid document: {detail}")]
    InvalidDocument { detail: String },
    #[error("invalid query: {detail}")]
    InvalidQuery { detail: String },
    #[error("the index is already open for writing elsewhere: {detail}")]
    Locked { detail: String },
    #[error("the index is closed")]
    Closed,
    #[error("storage error: {detail}")]
    Io { detail: String },
    #[error("internal error: {detail}")]
    Internal { detail: String },
}

impl SearchError {
    pub(crate) fn schema(m: impl Into<String>) -> Self {
        SearchError::InvalidSchema { detail: m.into() }
    }
    pub(crate) fn doc(m: impl Into<String>) -> Self {
        SearchError::InvalidDocument { detail: m.into() }
    }
    pub(crate) fn query(m: impl Into<String>) -> Self {
        SearchError::InvalidQuery { detail: m.into() }
    }
}

impl From<tantivy::TantivyError> for SearchError {
    fn from(e: tantivy::TantivyError) -> Self {
        use tantivy::TantivyError as T;
        match e {
            T::LockFailure(..) => SearchError::Locked {
                detail: e.to_string(),
            },
            T::IoError(_)
            | T::OpenDirectoryError(_)
            | T::OpenReadError(_)
            | T::OpenWriteError(_) => SearchError::Io {
                detail: e.to_string(),
            },
            T::SchemaError(_) => SearchError::InvalidSchema {
                detail: e.to_string(),
            },
            _ => SearchError::Internal {
                detail: e.to_string(),
            },
        }
    }
}

impl From<std::io::Error> for SearchError {
    fn from(e: std::io::Error) -> Self {
        SearchError::Io {
            detail: e.to_string(),
        }
    }
}

impl<T> From<std::sync::PoisonError<T>> for SearchError {
    fn from(_: std::sync::PoisonError<T>) -> Self {
        SearchError::Internal {
            detail: "a previous call panicked while holding the writer".into(),
        }
    }
}
