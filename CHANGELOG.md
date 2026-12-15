# Changelog

## Unreleased

First version, not yet on npm.

- Full-text search on iOS and Android with a Rust core (tantivy 0.27) behind UniFFI.
- Typos, prefixes, field boosts, stemming in 18 languages, accent folding, filters and
  highlights.
- Typos that change a word's stem are found too (`fullWordTypos`, on by default).
- CocoaPods podspec, and a `Package.swift` for Expo's SwiftPM plugin (preview, not yet verified
  in a full build).
