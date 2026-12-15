# `expo-tantivy`

Offline full-text search for Expo apps, built on [tantivy](https://github.com/quickwit-oss/tantivy)
0.27 (Rust). It handles typos, field boosts, prefix search, filters and highlights, and stems
words in 18 languages. The index is stored on disk and memory-mapped, so it doesn't sit in the
JavaScript heap. Every call runs off the JavaScript thread.

Status: 0.1.0, not published yet. Tested on the iOS simulator and an Android emulator, not yet
on physical devices.

If your data is already in SQLite and English prefix search is enough, use SQLite's FTS5
instead. It adds nothing to your app's size.

## How it compares

The example app's Compare tab runs the same notes and queries through `expo-tantivy`, SQLite
FTS5 (`expo-sqlite`) and Orama. These first results come from release builds on a simulator and
an emulator. See [the full results](example/compare/RESULTS.md).

- **Quality:** `expo-tantivy` passed 14 of 14 cases, Orama 12 and FTS5 11. Only `expo-tantivy`
  found `vegetables` from `vegtables`.
- **SQLite FTS5** indexes 2 to 7× faster and is as quick on small data. It can't match typos,
  and from 10,000 notes its slowest queries take several times longer.
- **Orama** matches typos too, but it runs on the JavaScript thread and keeps the index in
  memory. At 50,000 notes, indexing took 40 s on iOS and slow queries took 167 to 302 ms. Its
  index, saved as JSON, took 2.5 s to load on iOS and couldn't be saved on Android.
- **`expo-tantivy`** kept 95% of queries under 4 ms on iOS up to 50,000 notes, typos included,
  reopened its index in about 2 ms and had the smallest index on disk.

## Use it

```ts
import { openIndex, isTantivyError, TantivyErrorCode } from 'expo-tantivy';

const notes = await openIndex({
  path: 'search/notes', // relative: lives in a folder the OS doesn't back up
  schema: {
    id: { type: 'id' },
    title: { type: 'text', stored: true, boost: 2, language: 'en' },
    body: { type: 'text', stored: true, language: 'en' },
    tags: { type: 'keyword', stored: true },
    date: { type: 'date', stored: true },
  },
});

await notes.upsert([{ id: 'n1', title: 'Budget meeting', body: '…', tags: ['work'], date: new Date() }]);
await notes.commit(); // writes become visible to search here

const res = await notes.search({
  query: 'budjet', // typo on purpose
  fuzzy: 'auto', // the default
  prefix: true, // search as you type
  filter: { tags: 'work', date: { gte: lastMonth } },
  limit: 20,
  highlight: { fields: ['body'], maxChars: 160 },
});
// res.hits: [{ id, score, doc, highlights: { body: { text, ranges: [[start, end]] } } }]
// res.total, res.tookMs
```

Other methods: `delete(ids)`, `clear()`, `rollback()`, `count()`, `close()`, `destroy()`, plus
`deleteIndex(path)` and `libraryVersion()`. Errors reject with a stable `code`, listed in
`TantivyErrorCode`, such as `ERR_TANTIVY_SCHEMA_MISMATCH`. Check one with `isTantivyError(e, code)`.

Not in this version: sorting by a field, raw query syntax, automatic commits, `rebuild: true` on a
schema change, streamed bulk import and read-only bundled indexes.

## How search behaves

- Every word must match in at least one searched field. Fields are OR'd, words AND'd.
- Text is converted to lowercase and accents are removed (`cafe` finds `Café`). With `language`
  set, words are stemmed (`run` finds `Running`). Languages: `ar`, `da`, `de`, `el`, `en`, `es`,
  `fi`, `fr`, `hu`, `it`, `nl`, `no`, `pt`, `ro`, `ru`, `sv`, `ta` and `tr`.
- `fuzzy: 'auto'` doesn't allow a typo up to 3 letters, 1 from 4 letters, 2 from 8. A typo match
  scores below an exact match. In a stemmed field the word is matched two ways: its stem against
  the indexed stems, with the allowance set by the stem's length, and the word as typed against
  the words as written. So `vegtables` finds `vegetables` although their stems (`vegtabl`,
  `veget`) are far apart, and `meetings` (stem `meet`) doesn't reach `vegetables`.
- Matching words as written needs a second, smaller copy of each stemmed field. It adds about
  12% to the index and roughly doubles the time of typo queries. Set `fullWordTypos: false` on a
  field to skip it, at the cost of missing typos that change the stem.
- `prefix: true` treats the last word as unfinished. In stemmed fields it also matches stems up to
  3 letters shorter than what was typed (`runni` finds `running`, which is indexed as `run`).
  Prefixes start at 2 letters.
- Filters don't change the score. An empty query with filters lists every match.
- Highlight ranges count UTF-16 units, so `text.slice(start, end)` works directly.
- Upserts in one call are all-or-nothing: one bad document rejects the batch.
- Dates go in as a `Date` or milliseconds and come back as milliseconds. Range filters on dates
  compare to the second.
- Changing a field's type, stored flag, language or `fullWordTypos` needs a new index (`ERR_TANTIVY_SCHEMA_MISMATCH`). Catch it, call `deleteIndex(path)` and index your data again.
  Boosts can change freely.
- One open index per folder can write. Opening a folder that's already open in the app rejects
  with `ERR_TANTIVY_LOCKED`: share one handle, or `close()` it first. After a JS reload, opening
  works again, because the module closes the writers the previous JS runtime left open.

## Repository layout

- `src/`: the TypeScript API
- `ios/`, `android/`: the Expo module glue (Swift, Kotlin) and the generated UniFFI bindings
- `rust/`: the Rust crate and its tests
- `scripts/`: builds the prebuilt binaries into `ios/` and `android/`, plus a Swift smoke test
- `example/`: a test app with a self-test, a search box and a Compare tab

## Build from source

Needs Rust (rustup with the iOS and Android targets), cargo-ndk, Xcode and the Android NDK.

```sh
(cd rust && cargo test)       # 13 Rust tests
scripts/build-ios.sh          # ios/ExpoTantivyFFI.xcframework + ios/generated/expo_tantivy.swift
scripts/smoke-swift.sh        # runs the Swift bindings against a macOS build
scripts/build-android.sh      # android/src/main/jniLibs/<abi>/*.so + the Kotlin bindings
npm install && npm run build  # the TypeScript API
cd example && npm install && npx expo run:ios
```

Measured on December 15, 2026 (Xcode 27.2, NDK 29, rustc 1.100.1). Minimums follow Expo SDK 58:
iOS 16.4, Android API 24.

| Target | Size | Gzipped | Notes |
| --- | --- | --- | --- |
| iOS arm64 (linked-size proxy) | 3.2 MB | 1.43 MiB | Measured as a dylib. The stripped `.a` is 24.7 MiB because it has every object file. |
| Android arm64-v8a | 4.36 MiB | 1.76 MiB | LOAD align 0x4000 |
| Android armeabi-v7a | 2.72 MiB | 1.36 MiB | LOAD align 0x4000 |
| Android x86_64 | 5.09 MiB | 1.73 MiB | LOAD align 0x4000 |

JNA 5.17.0's `libjnidispatch.so`, which the Android bindings need, is also 16 KB aligned.
The npm package is 19.8 MiB packed (86 MiB unpacked), mostly the iOS XCFramework.

## License

MIT or Apache-2.0, at your choice.
