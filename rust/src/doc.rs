//! Converts documents between the JSON that JS sends and tantivy documents.

use serde_json::{Map, Value as Json};
use tantivy::schema::Value;
use tantivy::{DateTime, TantivyDocument};

use crate::error::SearchError;
use crate::schema::{FieldInfo, FieldKind};

/// Parses `docs_json`, which is either one JSON object or an array of objects.
pub(crate) fn parse_many(docs_json: &str) -> Result<Vec<Map<String, Json>>, SearchError> {
    let value: Json = serde_json::from_str(docs_json)
        .map_err(|e| SearchError::doc(format!("not valid JSON: {e}")))?;
    match value {
        Json::Object(o) => Ok(vec![o]),
        Json::Array(items) => items
            .into_iter()
            .enumerate()
            .map(|(i, v)| match v {
                Json::Object(o) => Ok(o),
                _ => Err(SearchError::doc(format!("item {i} is not an object"))),
            })
            .collect(),
        _ => Err(SearchError::doc(
            "expected an object or an array of objects",
        )),
    }
}

/// Reads the document's id as a string. Strings and whole numbers are accepted.
pub(crate) fn id_of(obj: &Map<String, Json>, id_field: &str) -> Result<String, SearchError> {
    match obj.get(id_field) {
        Some(Json::String(s)) if !s.is_empty() => Ok(s.clone()),
        Some(Json::Number(n)) if n.is_i64() || n.is_u64() => Ok(n.to_string()),
        Some(_) => Err(SearchError::doc(format!(
            "\"{id_field}\" must be a non-empty string or a whole number"
        ))),
        None => Err(SearchError::doc(format!("\"{id_field}\" is missing"))),
    }
}

fn values(v: &Json) -> Vec<&Json> {
    match v {
        Json::Array(items) => items.iter().collect(),
        Json::Null => vec![],
        other => vec![other],
    }
}

/// Builds a tantivy document. Keys that are not declared fields are ignored, and null skips a field.
pub(crate) fn to_tantivy(
    obj: &Map<String, Json>,
    fields: &[FieldInfo],
) -> Result<TantivyDocument, SearchError> {
    let mut doc = TantivyDocument::default();
    for info in fields {
        let Some(raw) = obj.get(&info.name) else {
            continue;
        };
        let bad = |what: &str| SearchError::doc(format!("\"{}\" must be {what}", info.name));
        if info.kind == FieldKind::Id {
            let id = id_of(obj, &info.name)?;
            doc.add_text(info.field, id);
            continue;
        }
        for v in values(raw) {
            match info.kind {
                FieldKind::Id => unreachable!(),
                FieldKind::Text | FieldKind::Keyword => {
                    let s = v
                        .as_str()
                        .ok_or_else(|| bad("a string or an array of strings"))?;
                    doc.add_text(info.field, s);
                    if let Some(w) = info.full_words {
                        doc.add_text(w, s);
                    }
                }
                FieldKind::Number => {
                    let n = v
                        .as_f64()
                        .filter(|n| n.is_finite())
                        .ok_or_else(|| bad("a number"))?;
                    doc.add_f64(info.field, n);
                }
                FieldKind::Date => {
                    let ms = v
                        .as_i64()
                        .or_else(|| {
                            v.as_f64()
                                .filter(|f| f.is_finite())
                                .map(|f| f.round() as i64)
                        })
                        .ok_or_else(|| bad("milliseconds since 1970 (use date.getTime())"))?;
                    doc.add_date(info.field, DateTime::from_timestamp_millis(ms));
                }
                FieldKind::Bool => {
                    let b = v.as_bool().ok_or_else(|| bad("true or false"))?;
                    doc.add_bool(info.field, b);
                }
            }
        }
    }
    Ok(doc)
}

/// Turns the stored fields of a hit back into a JSON object. A field with several values becomes an array.
pub(crate) fn to_json(doc: &TantivyDocument, fields: &[FieldInfo]) -> Map<String, Json> {
    let mut out = Map::new();
    for info in fields.iter().filter(|f| f.stored) {
        let mut vals: Vec<Json> = doc
            .get_all(info.field)
            .filter_map(|v| match info.kind {
                FieldKind::Id | FieldKind::Text | FieldKind::Keyword => {
                    v.as_str().map(|s| Json::String(s.to_string()))
                }
                FieldKind::Number => v
                    .as_f64()
                    .and_then(serde_json::Number::from_f64)
                    .map(Json::Number),
                FieldKind::Date => v
                    .as_datetime()
                    .map(|d| Json::from(d.into_timestamp_millis())),
                FieldKind::Bool => v.as_bool().map(Json::Bool),
            })
            .collect();
        match vals.len() {
            0 => {}
            1 => {
                out.insert(info.name.clone(), vals.pop().unwrap());
            }
            _ => {
                out.insert(info.name.clone(), Json::Array(vals));
            }
        }
    }
    out
}

/// The text of one field of a stored document, values joined by a blank line.
pub(crate) fn text_of(doc: &TantivyDocument, info: &FieldInfo) -> String {
    let parts: Vec<&str> = doc.get_all(info.field).filter_map(|v| v.as_str()).collect();
    parts.join("\n\n")
}
