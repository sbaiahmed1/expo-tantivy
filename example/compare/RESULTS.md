# Comparison results

`expo-tantivy` 0.1.0, SQLite FTS5 through `expo-sqlite` 58.0.19, and Orama 3.1.18, measured
with the Compare tab of the example app on December 15, 2026, after the two typo fixes.

These are first numbers, not published benchmarks. They come from a simulator and an emulator
on one Mac (Apple silicon), not from phones, and each figure is from a single run. Use them for
orders of magnitude, not for exact ratios.

- iOS: iPhone 18 Pro simulator, iOS 27.2, release build.
- Android: `Medium_Phone_API_37.0` emulator (arm64, `-gpu host`), release build with R8.

## How it was measured

- Each engine is set up the way its docs recommend:
  - FTS5: `porter unicode61 remove_diacritics 2`, `bm25` with the title weighted 2×, quoted
    words, and `word*` for prefixes.
  - Orama: English stemming, title boost 2×, and `threshold: 0` so that every word must match.
    Its sort index is off, because no engine sorts by field here. Typo tolerance follows
    `expo-tantivy`'s `'auto'` rule for the longest word.
- All engines AND the words of a query and return the same stored fields. Every call is
  timed from JavaScript around the awaited call, so bridge and parsing costs count for all of
  them.
- Indexing goes in batches of 2,000 documents and includes the commit. SQLite unpacks each
  batch from one JSON array with `json_each`, so it makes no bridge call per row.
- The corpus is generated with a fixed seed. Word frequencies follow a Zipf distribution. Each
  note has a 3 to 7 word title and a 40 to 120 word body.
- Each query kind runs 200 queries after 20 warm-up queries. Results show p50 and p95 latency
  in ms, and the share of queries that returned at least one hit. That share doesn't say whether
  the intended note was among the hits.
  - Exact: common, rare and two-word queries.
  - Typo: the same queries with one wrong letter per word of 5 letters or more.
  - Prefix: half of a word.
- "Reopen" closes the index, opens it again and runs one search. It runs in a warm process with
  a warm file cache, so a real cold start is slower.
- Orama keeps its index in memory and has no on-disk index of its own. Here its index is saved
  the simple way, with `save()` and `JSON.stringify` into one file. Its "size on disk" and
  "reopen" figures measure that method, which reads the file, parses it and loads it. Orama's
  persistence plugin has binary formats that weren't tried.
- Orama has no "whole words only" mode. Its `exact` option is a case-sensitive filter on the
  original text, which breaks stemming. So Orama always matches words as prefixes, which is a
  little more work than the other two do on exact queries.

## Result quality

The quality test uses 10 hand-written notes and 14 queries. A case passes when the right note
comes first and no filtered-out note appears. iOS and Android gave the same results.

"Stems only" is `expo-tantivy` with `fullWordTypos: false`, the behavior before typos were also
matched on the words as written.

| Case | Query | `expo-tantivy` | Stems only | SQLite FTS5 | Orama |
| --- | --- | :---: | :---: | :---: | :---: |
| Exact word | `budget` | pass | pass | pass | pass |
| 1 typo | `budjet` | pass | pass | fail | pass |
| Swapped letters | `lighthuose` | pass | pass | fail | pass |
| Missing letter | `vegtables` | pass | fail | fail | fail |
| Plural to singular, no loose typo match | `meetings` | pass | pass | pass | fail |
| Stemming | `runs` | pass | pass | pass | pass |
| Accent folding | `reunion` | pass | pass | pass | pass |
| Prefix | `lisb` | pass | pass | pass | pass |
| Prefix after words | `train to po` | pass | pass | pass | pass |
| All words must match | `river cold` | pass | pass | pass | pass |
| Title ranks above body | `review` | pass | pass | pass | pass |
| Punctuation in input | `budget?!` | pass | pass | pass | pass |
| Keyword filter | `plan` + tag work | pass | pass | pass | pass |
| Date filter | `flights` + after Nov 1 | pass | pass | pass | pass |
| **Passed** | | **14/14** | **13/14** | **11/14** | **12/14** |

Two cases test typos on stemmed words:

- `vegtables` stems to `vegtabl` and `vegetables` to `veget`, which are too far apart to match
  as stems. `expo-tantivy` also compares the typed word with the words as written, where the two
  are 1 typo apart. Without that copy, and in Orama, the note isn't found.
- `meetings` must find the meeting note but not the recipe note about vegetables. `expo-tantivy`
  sets the typo allowance from the stem `meet` (4 letters, 1 typo), so `veget` is out of reach.
  Orama still returns the recipe note.

## Speed and size

Latency is p50 / p95 in ms. "Stems only" shows what the full-word copy costs.

### iOS simulator

| Notes | | `expo-tantivy` | Stems only | SQLite FTS5 | Orama |
| --- | --- | --- | --- | --- | --- |
| 1,000 | Index | 118 ms | 105 ms | 18 ms | 931 ms |
| | Size on disk | 879 KB | 746 KB | 1.3 MB | 3.5 MB (saved JSON) |
| | Reopen | 2.2 ms | 1.8 ms | 1.6 ms | 68 ms |
| | Exact | 0.11 / 0.28 | 0.10 / 0.24 | 0.18 / 0.40 | 0.08 / 0.70 |
| | Typo | 0.60 / 1.37 | 0.36 / 0.67 | none | 6.11 / 15.4 |
| | Prefix | 0.26 / 0.34 | 0.25 / 0.35 | 0.19 / 0.54 | 0.07 / 1.28 |
| 10,000 | Index | 591 ms | 439 ms | 284 ms | 8,961 ms |
| | Size on disk | 7.0 MB | 6.3 MB | 13.4 MB | 30.9 MB (saved JSON) |
| | Reopen | 2.7 ms | 1.9 ms | 3.1 ms | 454 ms |
| | Exact | 0.31 / 0.57 | 0.33 / 0.49 | 0.31 / 2.29 | 0.64 / 13.4 |
| | Typo | 0.90 / 1.81 | 0.60 / 1.06 | none | 9.80 / 33.9 |
| | Prefix | 0.33 / 0.43 | 0.45 / 1.37 | 0.49 / 4.29 | 0.47 / 22.7 |
| 50,000 | Index | 2,325 ms | 1,746 ms | 894 ms | 40,392 ms |
| | Size on disk | 34.9 MB | 31.2 MB | 62.7 MB | 153.7 MB (saved JSON) |
| | Reopen | 2.0 ms | 1.9 ms | 6.3 ms | 2,522 ms |
| | Exact | 0.33 / 0.54 | 0.33 / 0.53 | 0.51 / 5.45 | 6.27 / 206 |
| | Typo | 1.78 / 3.53 | 0.92 / 1.69 | none | 21.2 / 167 |
| | Prefix | 0.39 / 0.83 | 0.36 / 0.73 | 1.44 / 15.7 | 4.65 / 302 |

Typo queries returned at least one hit in 85%, 99% and 100% of cases for `expo-tantivy` at the
three sizes, against 83%, 97% and 98% for stems only and 88%, 99% and 99% for Orama.

### Android emulator

This run is less reliable than the iOS one. The emulator was short of memory and swapping, and
SQLite and Orama ran up to 5× slower at 10,000 notes than in an earlier run. Index sizes are
exact and match iOS to the byte.

| Notes | | `expo-tantivy` | Stems only | SQLite FTS5 | Orama |
| --- | --- | --- | --- | --- | --- |
| 1,000 | Index | 126 ms | 101 ms | 24 ms | 1,018 ms |
| | Size on disk | 879 KB | 746 KB | 1.3 MB | 3.5 MB (saved JSON) |
| | Reopen | 4.7 ms | 1.5 ms | 1.7 ms | 64 ms |
| | Exact | 0.22 / 1.30 | 0.13 / 0.75 | 0.22 / 0.51 | 0.08 / 0.88 |
| | Typo | 0.64 / 1.43 | 0.35 / 0.95 | none | 5.56 / 15.1 |
| | Prefix | 0.31 / 0.77 | 0.27 / 0.62 | 0.27 / 0.75 | 0.08 / 1.28 |
| 10,000 | Index | 682 ms | 1,425 ms | 896 ms | 49,186 ms |
| | Size on disk | 7.0 MB | 6.3 MB | 13.4 MB | 30.9 MB (saved JSON) |
| | Reopen | 2.5 ms | 17.8 ms | 11.3 ms | 2,514 ms |
| | Exact | 0.29 / 0.72 | 1.42 / 5.24 | 2.08 / 8.73 | 0.93 / 22.4 |
| | Typo | 0.99 / 2.29 | 1.96 / 3.77 | none | 10.2 / 36.0 |
| | Prefix | 0.40 / 0.76 | 1.43 / 3.56 | 3.62 / 21.2 | 1.18 / 62.7 |
| 50,000 | Index | 4,758 ms | 6,623 ms | 1,814 ms | not measured |
| | Size on disk | 34.9 MB | 31.2 MB | 62.7 MB | not saved |
| | Reopen | 2.4 ms | 4.1 ms | 96 ms | not measured |
| | Exact | 0.50 / 1.96 | 0.48 / 1.18 | 0.63 / 6.84 | not measured |
| | Typo | 2.17 / 5.07 | 1.11 / 2.06 | none | not measured |
| | Prefix | 0.54 / 1.41 | 0.41 / 1.15 | 2.26 / 26.0 | not measured |

At 50,000 notes on Android, saving Orama's index as one JSON string failed again. The string is
about 150 MB, and passing it to the file write ran out of the app's Java heap
(`OutOfMemoryError`). The app then stalled while swapping and was restarted, so this run has no
Orama figures at that size. A binary or streamed format might not hit this limit.

## What the numbers say

The comparisons below use the iOS run.

- **`expo-tantivy` passes all 14 quality cases.** It's the only engine that finds a typo that
  changes the stem.
- **The full-word copy costs about 12% of index size** from 10,000 notes, makes indexing about
  a third slower and doubles the time of typo queries. Exact and prefix queries don't change.
  The generated words are barely changed by the stemmer, so the size cost on real English text
  still needs checking.
- **SQLite FTS5 indexes 2 to 7× faster** than `expo-tantivy` and is as fast on small data. It
  has no typo tolerance. From 10,000 notes, its p95 latency on exact and prefix queries is 4 to
  19× higher than `expo-tantivy`'s, and its index is almost twice as large.
- **`expo-tantivy`** keeps p95 under 4 ms for every query kind up to 50,000 notes, typos
  included. Reopening takes about 2 ms at every size, and its index is the smallest.
- **Orama** has the lowest median at 1,000 notes on exact and prefix queries. At that size it's
  in memory and needs no bridge call. It falls behind as the data grows:
  - Indexing is 8 to 17× slower than `expo-tantivy`, and it runs on the JavaScript thread.
  - At 50,000 notes, its p95 reaches 167 to 302 ms.
  - Saved as JSON, its index is about 4× `expo-tantivy`'s size and took 2.5 s to load at
    50,000 notes.

## Run it yourself

Build the example in release, since a debug build slows Orama far more than the native engines:

```sh
cd example
npx expo run:ios --configuration Release
npx expo run:android --variant release
```

Then open the Compare tab. Every result is also logged as one `[bench]` JSON line.
