// Runtime check of the generated Swift bindings against a macOS build of the crate.
// Catches what a typecheck can't: UniFFI's checksum and contract-version checks, which run
// on the first call, and real round trips of records, enums and errors.
import Foundation

func check(_ ok: Bool, _ what: String) {
    print(ok ? "  ok    \(what)" : "  FAIL  \(what)")
    if !ok { exit(1) }
}

let dir = FileManager.default.temporaryDirectory
    .appendingPathComponent("expo-tantivy-smoke-\(UUID().uuidString)").path
defer { try? FileManager.default.removeItem(atPath: dir) }

let fields = [
    FieldDef(name: "id", kind: .id, stored: true, boost: nil, language: nil, fullWordTypos: nil),
    FieldDef(name: "title", kind: .text, stored: true, boost: 2, language: "en", fullWordTypos: nil),
    FieldDef(name: "body", kind: .text, stored: true, boost: nil, language: "en", fullWordTypos: nil),
]

do {
    let index = try TantivyIndex.open(path: dir, fields: fields)
    let queued = try index.upsert(docsJson: """
    [{"id":"a","title":"Budget meeting","body":"We reviewed the quarterly budget."},
     {"id":"b","title":"Holiday plans","body":"Flights to Lisbon in March."}]
    """)
    check(queued == 2, "upsert queued 2")
    check(index.numDocs() == 0, "nothing visible before commit")
    try index.commit()
    check(index.numDocs() == 2, "2 docs after commit")

    let res = try index.search(options: SearchOptions(
        query: "budjet", fields: nil, fuzzy: .auto, prefix: false, limit: 10, offset: 0,
        filters: [], highlight: HighlightOptions(fields: ["body"], maxChars: nil)))
    check(res.hits.first?.id == "a", "typo 'budjet' finds doc a")
    check(res.hits.first?.highlights.first?.ranges.isEmpty == false, "highlight has ranges")

    do {
        _ = try TantivyIndex.open(path: dir, fields: fields)
        check(false, "second writer on the same folder throws")
    } catch let e as SearchError {
        check(true, "second writer on the same folder throws SearchError (\(e))")
    }

    try index.closeWriter()
    check(try index.search(options: SearchOptions(
        query: "lisbon", fields: nil, fuzzy: .off, prefix: false, limit: 10, offset: 0,
        filters: [], highlight: nil)).hits.count == 1, "search works after closeWriter")
} catch {
    print("  FAIL  unexpected error: \(error)")
    exit(1)
}
print("smoke test passed")
