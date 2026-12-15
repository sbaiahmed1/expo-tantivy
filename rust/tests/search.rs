use expo_tantivy::*;

fn fields() -> Vec<FieldDef> {
    let f = |name: &str, kind, stored, boost, language: Option<&str>| FieldDef {
        name: name.into(),
        kind,
        stored,
        boost,
        language: language.map(String::from),
        full_word_typos: None,
    };
    vec![
        f("id", FieldKind::Id, true, None, None),
        f("title", FieldKind::Text, true, Some(2.0), Some("en")),
        f("body", FieldKind::Text, true, None, Some("en")),
        f("tag", FieldKind::Keyword, true, None, None),
        f("price", FieldKind::Number, true, None, None),
        f("created", FieldKind::Date, true, None, None),
        f("done", FieldKind::Bool, true, None, None),
    ]
}

fn opts(q: &str) -> SearchOptions {
    SearchOptions {
        query: q.into(),
        fields: None,
        fuzzy: Fuzzy::Off,
        prefix: false,
        limit: 10,
        offset: 0,
        filters: vec![],
        highlight: None,
    }
}

const DOCS: &str = r#"[
  {"id": "1", "title": "Running shoes for trail", "body": "Light shoes that grip on wet rocks.", "tag": "sport", "price": 120, "created": 1735689600000, "done": true},
  {"id": "2", "title": "Coffee grinder", "body": "A burr grinder for espresso and filter coffee.", "tag": "kitchen", "price": 89.5, "created": 1738368000000, "done": false},
  {"id": 3, "title": "Café au lait", "body": "Recipe notes: hot milk and coffee, half and half.", "tag": "kitchen", "price": 4, "created": 1740787200000, "done": true, "extra": "ignored"}
]"#;

fn open_with_docs(dir: &tempfile::TempDir) -> std::sync::Arc<TantivyIndex> {
    let index =
        TantivyIndex::open(dir.path().join("notes").to_string_lossy().into(), fields()).unwrap();
    assert_eq!(index.upsert(DOCS.into()).unwrap(), 3);
    index.commit().unwrap();
    index
}

fn ids(r: &SearchResult) -> Vec<&str> {
    r.hits.iter().map(|h| h.id.as_str()).collect()
}

#[test]
fn add_commit_and_search() {
    let dir = tempfile::tempdir().unwrap();
    let index =
        TantivyIndex::open(dir.path().join("i").to_string_lossy().into(), fields()).unwrap();
    index.upsert(DOCS.into()).unwrap();
    // Nothing is visible before commit.
    assert_eq!(index.num_docs(), 0);
    assert_eq!(index.search(opts("coffee")).unwrap().total, 0);
    index.commit().unwrap();
    assert_eq!(index.num_docs(), 3);

    let r = index.search(opts("coffee")).unwrap();
    assert_eq!(r.total, 2);
    // Title matches count double, so the grinder (coffee in both) comes first.
    assert_eq!(ids(&r), vec!["2", "3"]);
}

#[test]
fn stemming_accents_and_numeric_ids() {
    let dir = tempfile::tempdir().unwrap();
    let index = open_with_docs(&dir);
    assert_eq!(ids(&index.search(opts("run")).unwrap()), vec!["1"]); // "Running" stems to "run"
    assert_eq!(ids(&index.search(opts("cafe")).unwrap()), vec!["3"]); // accent folded
    let hit = &index.search(opts("lait")).unwrap().hits[0];
    assert_eq!(hit.id, "3"); // a numeric id comes back as a string
    let doc: serde_json::Value = serde_json::from_str(&hit.doc_json).unwrap();
    assert_eq!(doc["title"], "Café au lait"); // the original text is kept
    assert_eq!(doc["created"], 1740787200000i64);
    assert!(doc.get("extra").is_none());
}

#[test]
fn every_word_must_match_somewhere() {
    let dir = tempfile::tempdir().unwrap();
    let index = open_with_docs(&dir);
    // "espresso" is in a body and "grinder" in the title of the same document.
    assert_eq!(
        ids(&index.search(opts("grinder espresso")).unwrap()),
        vec!["2"]
    );
    assert_eq!(index.search(opts("grinder rocks")).unwrap().total, 0);
}

#[test]
fn typos() {
    let dir = tempfile::tempdir().unwrap();
    let index = open_with_docs(&dir);
    assert_eq!(index.search(opts("grnder")).unwrap().total, 0);
    let mut o = opts("grnder");
    o.fuzzy = Fuzzy::Auto;
    assert_eq!(ids(&index.search(o).unwrap()), vec!["2"]);
    // Three letters: Auto allows no typo.
    let mut o = opts("mlk");
    o.fuzzy = Fuzzy::Auto;
    assert_eq!(index.search(o).unwrap().total, 0);
    // One typo allowed for every word.
    let mut o = opts("coffe");
    o.fuzzy = Fuzzy::Distance { max_typos: 1 };
    assert_eq!(index.search(o).unwrap().total, 2);
}

#[test]
fn search_as_you_type() {
    let dir = tempfile::tempdir().unwrap();
    let index = open_with_docs(&dir);
    let mut o = opts("espr");
    o.prefix = true;
    assert_eq!(ids(&index.search(o).unwrap()), vec!["2"]);
    // "runn" is longer than the stem "run" that "Running" is indexed as, and still finds it.
    let mut o = opts("trail runn");
    o.prefix = true;
    assert_eq!(ids(&index.search(o.clone()).unwrap()), vec!["1"]);
    o.prefix = false;
    assert_eq!(index.search(o).unwrap().total, 0);
}

#[test]
fn filters() {
    let dir = tempfile::tempdir().unwrap();
    let index = open_with_docs(&dir);
    let with = |q: &str, filters: Vec<Filter>| {
        let mut o = opts(q);
        o.filters = filters;
        ids(&index.search(o).unwrap())
            .into_iter()
            .map(String::from)
            .collect::<Vec<_>>()
    };
    assert_eq!(
        with(
            "coffee",
            vec![Filter::Equals {
                field: "tag".into(),
                value: "kitchen".into()
            }]
        )
        .len(),
        2
    );
    assert_eq!(
        with(
            "",
            vec![Filter::Equals {
                field: "tag".into(),
                value: "sport".into()
            }]
        ),
        vec!["1"]
    );
    assert_eq!(
        with(
            "coffee",
            vec![Filter::Range {
                field: "price".into(),
                min: Some(50.0),
                max: None
            }]
        ),
        vec!["2"]
    );
    assert_eq!(
        with(
            "",
            vec![Filter::BoolEquals {
                field: "done".into(),
                value: false
            }]
        ),
        vec!["2"]
    );
    // Dates: from Feb 1 2025 on.
    let mut from_feb = with(
        "",
        vec![Filter::Range {
            field: "created".into(),
            min: Some(1738368000000.0),
            max: None,
        }],
    );
    from_feb.sort();
    assert_eq!(from_feb, vec!["2", "3"]);
    // An empty query with no filters returns everything.
    assert_eq!(index.search(opts("")).unwrap().total, 3);
}

#[test]
fn highlights_exact_typo_and_prefix_matches() {
    let dir = tempfile::tempdir().unwrap();
    let index = open_with_docs(&dir);
    let mut o = opts("cafe grindr");
    o.fuzzy = Fuzzy::Auto;
    o.fields = Some(vec!["title".into()]);
    o.query = "grindr".into();
    o.highlight = Some(HighlightOptions {
        fields: vec!["title".into(), "body".into()],
        max_chars: None,
    });
    let r = index.search(o).unwrap();
    let h = &r.hits[0].highlights;
    let title = h.iter().find(|h| h.field == "title").unwrap();
    let marked: Vec<&str> = title
        .ranges
        .iter()
        .map(|r| &title.fragment[r.start as usize..r.end as usize])
        .collect();
    assert_eq!(marked, vec!["grinder"]);
    // The body has "grinder" too, so it is highlighted even though only the title was searched.
    assert!(h.iter().any(|h| h.field == "body"));

    // Offsets count UTF-16 units: "Café" is 4 units even though é is 2 bytes.
    let mut o = opts("au");
    o.highlight = Some(HighlightOptions {
        fields: vec!["title".into()],
        max_chars: None,
    });
    let r = index.search(o).unwrap();
    let t = &r.hits[0].highlights[0];
    assert_eq!(t.fragment, "Café au lait");
    assert_eq!(t.ranges, vec![TextRange { start: 5, end: 7 }]);
}

#[test]
fn upsert_replaces_and_delete_removes() {
    let dir = tempfile::tempdir().unwrap();
    let index = open_with_docs(&dir);
    index
        .upsert(
            r#"{"id": "2", "title": "Tea kettle", "body": "Boils water.", "tag": "kitchen"}"#
                .into(),
        )
        .unwrap();
    index.commit().unwrap();
    assert_eq!(index.num_docs(), 3);
    assert_eq!(index.search(opts("grinder")).unwrap().total, 0);
    assert_eq!(ids(&index.search(opts("kettle")).unwrap()), vec!["2"]);

    index.delete(vec!["2".into(), "missing".into()]).unwrap();
    index.commit().unwrap();
    assert_eq!(index.num_docs(), 2);

    index
        .upsert(r#"{"id": "9", "title": "Draft"}"#.into())
        .unwrap();
    index.rollback().unwrap();
    index.commit().unwrap();
    assert_eq!(index.num_docs(), 2);

    index.clear().unwrap();
    index.commit().unwrap();
    assert_eq!(index.num_docs(), 0);
}

#[test]
fn a_bad_document_leaves_the_batch_untouched() {
    let dir = tempfile::tempdir().unwrap();
    let index = open_with_docs(&dir);
    let err = index
        .upsert(r#"[{"id": "7", "title": "Fine"}, {"id": "8", "price": "cheap"}]"#.into())
        .unwrap_err();
    assert!(
        matches!(err, SearchError::InvalidDocument { ref detail } if detail.starts_with("item 1")),
        "{err}"
    );
    assert!(matches!(
        index.upsert(r#"{"title": "no id"}"#.into()),
        Err(SearchError::InvalidDocument { .. })
    ));
    index.commit().unwrap();
    assert_eq!(index.num_docs(), 3);
}

#[test]
fn reopen_keeps_data_and_checks_the_schema() {
    let dir = tempfile::tempdir().unwrap();
    let path: String = dir.path().join("notes").to_string_lossy().into();
    {
        let index = open_with_docs(&dir);
        // A second writer on the same folder is refused while the first is open.
        assert!(matches!(
            TantivyIndex::open(path.clone(), fields()),
            Err(SearchError::Locked { .. })
        ));
        index.close_writer().unwrap();
        assert!(matches!(index.commit(), Err(SearchError::Closed)));
        // Search still works after close_writer.
        assert_eq!(index.search(opts("coffee")).unwrap().total, 2);
    }
    let mut changed_boost = fields();
    changed_boost[1].boost = Some(5.0);
    let index = TantivyIndex::open(path.clone(), changed_boost).unwrap();
    assert_eq!(index.num_docs(), 3);
    drop(index);

    let mut other = fields();
    other[2].language = Some("fr".into());
    assert!(matches!(
        TantivyIndex::open(path, other),
        Err(SearchError::SchemaMismatch { .. })
    ));
}

#[test]
fn invalid_input_is_reported() {
    let dir = tempfile::tempdir().unwrap();
    let p = |n: &str| dir.path().join(n).to_string_lossy().into_owned();
    let mut no_id = fields();
    no_id.remove(0);
    assert!(matches!(
        TantivyIndex::open(p("a"), no_id),
        Err(SearchError::InvalidSchema { .. })
    ));
    let mut bad_lang = fields();
    bad_lang[1].language = Some("xx".into());
    assert!(matches!(
        TantivyIndex::open(p("b"), bad_lang),
        Err(SearchError::InvalidSchema { .. })
    ));

    let index = open_with_docs(&dir);
    let mut o = opts("x");
    o.fields = Some(vec!["tag".into()]);
    assert!(matches!(
        index.search(o),
        Err(SearchError::InvalidQuery { .. })
    ));
    let mut o = opts("x");
    o.limit = 0;
    assert!(matches!(
        index.search(o),
        Err(SearchError::InvalidQuery { .. })
    ));
    let mut o = opts("");
    o.filters = vec![Filter::Range {
        field: "tag".into(),
        min: Some(1.0),
        max: None,
    }];
    assert!(matches!(
        index.search(o),
        Err(SearchError::InvalidQuery { .. })
    ));
}

#[test]
fn paging() {
    let dir = tempfile::tempdir().unwrap();
    let index = open_with_docs(&dir);
    let mut o = opts("coffee");
    o.limit = 1;
    let first = index.search(o.clone()).unwrap();
    o.offset = 1;
    let second = index.search(o).unwrap();
    assert_eq!(first.total, 2);
    assert_eq!(ids(&first), vec!["2"]);
    assert_eq!(ids(&second), vec!["3"]);
}

#[test]
fn typo_budget_follows_the_stem() {
    let dir = tempfile::tempdir().unwrap();
    let index =
        TantivyIndex::open(dir.path().join("notes").to_string_lossy().into(), fields()).unwrap();
    index
        .upsert(
            r#"[
  {"id": "m", "title": "Team meeting", "body": "Agenda for the weekly meeting."},
  {"id": "v", "title": "Recipe ideas", "body": "Roast vegetables with garlic."}
]"#
            .into(),
        )
        .unwrap();
    index.commit().unwrap();
    // "meetings" stems to "meet": 4 letters, so 1 typo. "veget" is 2 edits away and must not match.
    let mut o = opts("meetings");
    o.fuzzy = Fuzzy::Auto;
    assert_eq!(ids(&index.search(o).unwrap()), vec!["m"]);
    // Typos still work where the stem keeps its shape: "garlik" is 1 edit from "garlic".
    let mut o = opts("garlik");
    o.fuzzy = Fuzzy::Auto;
    assert_eq!(ids(&index.search(o).unwrap()), vec!["v"]);
}

#[test]
fn typos_that_change_the_stem() {
    let docs = r#"[{"id": "v", "title": "Recipe ideas", "body": "Roast vegetables with garlic."}]"#;
    let search = |full_words: Option<bool>| {
        let dir = tempfile::tempdir().unwrap();
        let mut defs = fields();
        for d in defs.iter_mut().filter(|d| d.kind == FieldKind::Text) {
            d.full_word_typos = full_words;
        }
        let index =
            TantivyIndex::open(dir.path().join("n").to_string_lossy().into(), defs).unwrap();
        index.upsert(docs.into()).unwrap();
        index.commit().unwrap();
        let mut o = opts("vegtables");
        o.fuzzy = Fuzzy::Auto;
        o.highlight = Some(HighlightOptions {
            fields: vec!["body".into()],
            max_chars: Some(80),
        });
        index.search(o).unwrap()
    };
    // "vegtables" stems to "vegtabl" and "vegetables" to "veget": too far apart as stems.
    assert_eq!(search(Some(false)).total, 0);
    // As written, the two words are 1 typo apart.
    let r = search(None);
    assert_eq!(ids(&r), vec!["v"]);
    let h = &r.hits[0].highlights[0];
    let r0 = &h.ranges[0];
    let marked: String = h
        .fragment
        .encode_utf16()
        .skip(r0.start as usize)
        .take((r0.end - r0.start) as usize)
        .map(|c| c as u8 as char)
        .collect();
    assert_eq!(marked, "vegetables");
}

#[test]
fn full_word_typos_is_text_only() {
    let dir = tempfile::tempdir().unwrap();
    let mut defs = fields();
    defs[3].full_word_typos = Some(true); // "tag", a keyword field
    assert!(TantivyIndex::open(dir.path().join("n").to_string_lossy().into(), defs).is_err());
}
