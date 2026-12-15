<div align="center">

![A crab with a magnifying glass looks through a box of index cards, beside the words "Full-text search" and "Run Tantivy offline in your Expo app"](.github/assets/cover.png)

# `expo-tantivy`

**Fast, typo-tolerant offline search for Expo apps.**

Search tens of thousands of notes, messages or products in a few milliseconds, right on the
device and offline.

[![npm](https://img.shields.io/npm/v/expo-tantivy)](https://www.npmjs.com/package/expo-tantivy)
[![CI](https://github.com/sbaiahmed1/expo-tantivy/actions/workflows/ci.yml/badge.svg)](https://github.com/sbaiahmed1/expo-tantivy/actions/workflows/ci.yml)
![iOS 16.4+](https://img.shields.io/badge/iOS-16.4%2B-000000?logo=apple)
![Android API 24+](https://img.shields.io/badge/Android-API%2024%2B-3DDC84?logo=android&logoColor=white)
![Expo SDK 58](https://img.shields.io/badge/Expo-SDK%2058-000020?logo=expo)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

</div>

`expo-tantivy` puts a real search engine in your app. It's built on
[tantivy](https://github.com/quickwit-oss/tantivy), the Rust search library behind Quickwit,
and it ships as a prebuilt native module for iOS and Android.

```ts
const { hits } = await notes.search({ query: 'budjet' });
// finds "Budget meeting" despite the typo
```

## Why use `expo-tantivy`

- **Finds what users mean.** It forgives typos, matches `running` when someone types `run`,
  ignores accents so that `cafe` finds `Café`, and returns results while the user is still
  typing.
- **Keeps up as data grows.** 95% of searches on 50,000 notes finished in under 4 ms on the
  iOS simulator, typos included.
- **Keeps your app smooth.** Every call runs off the JavaScript thread, and the index is stored in
  files on disk, not in JavaScript memory.
- **Ranks results well.** Titles can count more than bodies, and each result comes with
  highlighted passages ready to render.
- **Speaks 18 languages.** Word endings are handled for Arabic, Danish, Dutch, English, Finnish,
  French, German, Greek, Hungarian, Italian, Norwegian, Portuguese, Romanian, Russian, Spanish,
  Swedish, Tamil and Turkish.
- **Filters and searches in one call.** Narrow results by tag, number, date or yes/no field.

## How it compares

The example app's Compare tab runs the same notes and queries through `expo-tantivy`, SQLite
FTS5 (`expo-sqlite`) and Orama. These figures come from release builds on the iOS simulator
with 50,000 generated notes, one run each.

| | `expo-tantivy` | SQLite FTS5 | Orama |
| --- | :---: | :---: | :---: |
| Search quality cases passed | **14 / 14** | 11 / 14 | 12 / 14 |
| Handles typos | **Yes** | No | Yes |
| Slowest 5% of typo searches | **3.5 ms** | No typo search | 167 ms |
| Slowest 5% of prefix searches | **0.8 ms** | 15.7 ms | 302 ms |
| Index 50,000 notes | 2.3 s | **0.9 s** | 40 s |
| Index size on disk | **34.9 MB** | 62.7 MB | 153.7 MB |
| Open a saved index | **2 ms** | 6 ms | 2.5 s |
| Runs off the JavaScript thread | **Yes** | **Yes** | No |

SQLite FTS5 builds its index faster and doesn't add to your app's size if it already uses
`expo-sqlite`. If your data is already in SQLite and English prefix search is enough, use FTS5.

<details>
<summary><strong>The 14 search quality cases</strong></summary>

<br>

Each engine indexes the same 10 short notes. A case passes when the expected note comes first
and no filtered-out note is in the results. The results were the same on iOS and Android.

| Query | Must find first | What it checks | `expo-tantivy` | SQLite FTS5 | Orama |
| --- | --- | --- | :---: | :---: | :---: |
| `budget` | Budget meeting | An exact word | Pass | Pass | Pass |
| `budjet` | Budget meeting | One wrong letter | Pass | **Fail** | Pass |
| `lighthuose` | Book notes, about a lighthouse keeper | Swapped letters | Pass | **Fail** | Pass |
| `vegtables` | Recipe ideas, with roasted vegetables | A missing letter that changes the word's root | Pass | **Fail** | **Fail** |
| `meetings` | Budget meeting, without Recipe ideas | A plural that finds the singular, with no loose typo match on `vegetables` | Pass | Pass | **Fail** |
| `runs` | Running log | Other forms of a word | Pass | Pass | Pass |
| `reunion` | Réunion produit | Accents ignored | Pass | Pass | Pass |
| `lisb` | Holiday plans, with flights to Lisbon | An unfinished word | Pass | Pass | Pass |
| `train to po` | Holiday plans, with a train to Porto | An unfinished last word after full words | Pass | Pass | Pass |
| `river cold` | Running log | Every word must match | Pass | Pass | Pass |
| `review` | Quarterly review, ranked over a note that says "reviewed" | A match in the title ranks first | Pass | Pass | Pass |
| `budget?!` | Budget meeting | Punctuation in the query | Pass | Pass | Pass |
| `plan`, tagged work | Budget meeting, without Holiday plans or Garden plan | A tag filter | Pass | Pass | Pass |
| `flights`, after November 1 | Tokyo trip, without Holiday plans | A date filter | Pass | Pass | Pass |
| **Passed** | | | **14 / 14** | **11 / 14** | **12 / 14** |

</details>

The [full results](example/compare/RESULTS.md) list every case, three data sizes, Android, and how
each engine was set up.

## Installation

> **Early version.** 0.1 is tested on the iOS simulator and the Android emulator, not yet on
> physical devices.

Install it in your Expo project:

```sh
npx expo install expo-tantivy
```

It contains native code, so it doesn't run in Expo Go. Use a
[development build](https://docs.expo.dev/develop/development-builds/introduction/), for example
with `npx expo run:ios` or `npx expo run:android`.

- iOS 16.4 or later
- Android API 24 or later
- Expo SDK 58

On iOS it installs through CocoaPods, the default. Expo's SwiftPM support is still a preview:
the CI builds an Expo 58 app with it on Xcode 26, with a workaround for two of Expo's own files.

The iOS simulator build runs on Mac computers with Apple silicon only. With CocoaPods, nothing
else is needed. With SwiftPM, set `EXCLUDED_ARCHS[sdk=iphonesimulator*]` to `x86_64` in your
app target if a simulator build fails to link.

## Quick start

Open an index with a schema, add documents, and search:

```ts
import { openIndex } from 'expo-tantivy';

const notes = await openIndex({
  path: 'search/notes',
  schema: {
    id: { type: 'id' },
    title: { type: 'text', stored: true, boost: 2, language: 'en' },
    body: { type: 'text', stored: true, language: 'en' },
    tags: { type: 'keyword', stored: true },
    date: { type: 'date', stored: true },
  },
});

await notes.upsert([
  { id: 'n1', title: 'Budget meeting', body: 'Review the Q3 budget.', tags: ['work'], date: new Date() },
]);
await notes.commit(); // changes become searchable here

const { hits, total } = await notes.search({ query: 'budjet' });
// hits[0].doc.title === 'Budget meeting'
```

A relative `path` such as `'search/notes'` is kept in a folder the system doesn't back up. An
absolute path or a `file://` address is used as given.

### Search as you type

Set `prefix: true` so that the last word can be unfinished, and ask for highlighted passages:

```ts
const lastMonth = Date.now() - 30 * 24 * 60 * 60 * 1000;

const { hits } = await notes.search({
  query: 'budget rev',
  prefix: true,
  filter: { tags: 'work', date: { gte: lastMonth } },
  limit: 20,
  highlight: { fields: ['body'], maxChars: 160 },
});

for (const hit of hits) {
  const body = hit.highlights.body; // missing when the body has no match
  const words = body?.ranges.map(([start, end]) => body.text.slice(start, end));
  // the words that matched, in the order they appear in the body
}
```

## Schema

Each key of the schema is a field. Exactly one field has the type `id`.

| Type | Options | Description |
| --- | --- | --- |
| `id` | None | Stores the unique key of each document. It's always stored. |
| `text` | `stored`, `boost`, `language`, `fullWordTypos` | Stores text to search, split into words, in lowercase and without accents. |
| `keyword` | `stored` | Stores one exact value or a list of them, such as tags, to filter on. |
| `number` | `stored` | Stores a number to filter on by range. |
| `date` | `stored` | Stores a `Date` or milliseconds, and returns milliseconds. |
| `bool` | `stored` | Stores `true` or `false` to filter on. |

| Option | Description |
| --- | --- |
| `stored` | Returns the field's value in `hit.doc`. Search works without it. |
| `boost` | Multiplies the score of matches in this field, so `2` makes a title count twice. |
| `language` | Matches other forms of a word, so `run` finds `running`. Takes one of `ar`, `da`, `de`, `el`, `en`, `es`, `fi`, `fr`, `hu`, `it`, `nl`, `no`, `pt`, `ro`, `ru`, `sv`, `ta` or `tr`. |
| `fullWordTypos` | Catches typos that change a word's root, such as `vegtables` for `vegetables`. Defaults to `true`. Set it to `false` for an index about 12% smaller and typo searches about twice as fast. |

## API

`openIndex(options)` opens the index at `options.path`, creating it if needed, and returns a
`SearchIndex`.

| Method | Description |
| --- | --- |
| `upsert(docs)` | Adds documents, replacing any with the same id. One bad document rejects the whole call. |
| `delete(ids)` | Removes the documents with these ids. |
| `clear()` | Removes every document. |
| `commit()` | Saves the changes so far and makes them visible to `search`. |
| `rollback()` | Drops the changes made since the last `commit`. |
| `search(options)` | Returns `{ hits, total, tookMs }` for one page of results. |
| `count()` | Returns how many documents `search` can see. |
| `close()` | Closes the index. Changes that weren't committed are lost. |
| `destroy()` | Closes the index and deletes its files. |

| Function | Description |
| --- | --- |
| `deleteIndex(path)` | Deletes the index at `path`, closing it first if it's open. |
| `libraryVersion()` | Returns the module and tantivy versions, for bug reports. |
| `isTantivyError(error, code?)` | Returns whether `error` came from `expo-tantivy`, optionally with a specific code. |

| Search option | Description |
| --- | --- |
| `query` | Sets the text to search for. An empty query lists every document that passes the filters. |
| `fields` | Limits the search to these text fields. Defaults to every text field. |
| `fuzzy` | Sets the typo tolerance: `'auto'`, the default, `'off'`, or `0`, `1` or `2` typos per word. |
| `prefix` | Treats the last word as unfinished, for search as you type. Defaults to `false`. |
| `filter` | Keeps only documents whose fields match every entry, without changing the ranking. |
| `limit` | Sets how many results to return, from 1 to 1000. Defaults to 20. |
| `offset` | Skips this many results, for paging. |
| `highlight` | Returns highlighted passages for these stored text fields, up to `maxChars` long. |

## How search behaves

- Every word of the query must appear in at least one of the searched fields.
- With `fuzzy: 'auto'`, words of up to 3 letters must be exact, words of 4 to 7 letters allow 1
  typo, and longer words allow 2. A match with a typo ranks below an exact match.
- With `prefix: true`, the last word matches from its second letter, so `lisb` finds `Lisbon`.
- Filters never change the ranking. A filter on a date compares to the second.
- Highlight ranges count positions the way JavaScript strings do, so `text.slice(start, end)`
  works with emoji and accented letters.

## Handling errors

Every error rejects with a stable `code` from `TantivyErrorCode`, the same on iOS and Android.
The one to plan for is a schema change. If you change a field's type, `stored`, `language` or
`fullWordTypos`, the existing index can't be reused. Changing a `boost` is fine.

```ts
import { deleteIndex, isTantivyError, openIndex, TantivyErrorCode, type Schema } from 'expo-tantivy';

async function openNotes(schema: Schema) {
  try {
    return await openIndex({ path: 'search/notes', schema });
  } catch (e) {
    if (!isTantivyError(e, TantivyErrorCode.SchemaMismatch)) throw e;
    await deleteIndex('search/notes');
    const index = await openIndex({ path: 'search/notes', schema });
    // add your documents again here
    return index;
  }
}
```

Only one open index can write to a folder. Opening the same path twice rejects with
`ERR_TANTIVY_LOCKED`, so share one `SearchIndex`, or `close()` it first. After a JavaScript
reload, the path opens again.

| Code | Description |
| --- | --- |
| `ERR_TANTIVY_INVALID_SCHEMA` | Rejects a schema that isn't valid. |
| `ERR_TANTIVY_SCHEMA_MISMATCH` | Rejects a schema that differs from the one the index was created with. |
| `ERR_TANTIVY_INVALID_DOCUMENT` | Rejects a document with a missing id or a value of the wrong type. |
| `ERR_TANTIVY_INVALID_QUERY` | Rejects search options that aren't valid, such as an unknown field. |
| `ERR_TANTIVY_LOCKED` | Rejects opening a folder that another open index is writing to. |
| `ERR_TANTIVY_CLOSED` | Rejects writes after the index was closed for writing. Search still works. |
| `ERR_TANTIVY_INVALID_PATH` | Rejects an empty path or one that leaves the module's folder with `..`. |
| `ERR_TANTIVY_IO` | Reports that reading or writing the index files failed. |
| `ERR_TANTIVY_INTERNAL` | Reports a bug in `expo-tantivy`. Open an issue with the message. |

## Not in this version

Sorting by a field, a query language with operators, automatic commits, rebuilding the index
on a schema change, streamed bulk import and read-only indexes bundled with the app.

## Contributing

The repository has the Rust search core in `rust/`, the Swift and Kotlin module in `ios/` and
`android/`, the TypeScript API in `src/`, and an example app in `example/` with a self-test, a
search box and the Compare tab.

You need Rust through rustup, cargo-ndk, Xcode and the Android NDK:

```sh
(cd rust && cargo test)       # the Rust tests
scripts/build-ios.sh          # ios/ExpoTantivyFFI.xcframework and the Swift bindings
scripts/smoke-swift.sh        # runs the Swift bindings on macOS
scripts/build-android.sh      # android/src/main/jniLibs and the Kotlin bindings
npm install && npm run build  # the TypeScript API
cd example && npm install && npx expo run:ios
```

The native library adds 1.4 to 1.8 MiB to a download, gzipped:

| Target | Size | Gzipped |
| --- | --- | --- |
| iOS arm64, linked | 3.2 MB | 1.43 MiB |
| Android arm64-v8a | 4.36 MiB | 1.76 MiB |
| Android armeabi-v7a | 2.72 MiB | 1.36 MiB |
| Android x86_64 | 5.09 MiB | 1.73 MiB |

Measured on December 15, 2026, with Xcode 27.2, NDK 29 and rustc 1.100.1. The iOS figure is the
size once linked into an app, because the static library contains every object file. Every
Android library, and the `libjnidispatch.so` it needs from JNA 5.17.0, is aligned for 16 KB
memory pages.

## Credits

The search itself is done by [tantivy](https://github.com/quickwit-oss/tantivy), created by Paul
Masurel and developed by its contributors in the quickwit-oss organization, under the MIT
license. Its index format, ranking, typo matching and stemming do the work this module exposes.
Mozilla's [UniFFI](https://github.com/mozilla/uniffi-rs) generates the Swift and Kotlin bindings
to the Rust code.

This is an independent community module. It is not affiliated with or endorsed by Expo or the
Tantivy project.

## License

[MIT](LICENSE)
