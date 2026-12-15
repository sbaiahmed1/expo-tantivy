<!-- Title: use a conventional commit, e.g. "fix(android): …" or "feat: …" -->

## What and why

<!-- What does this change, and what problem does it solve? Link the issue if there is one: Fixes #123 -->

## Platforms

- [ ] iOS
- [ ] Android
- [ ] Rust core
- [ ] None (docs, CI, tooling)

## How it was tested

<!-- Say what you ran and on what: device or simulator, OS version, Expo SDK. -->

- [ ] `npm run lint` and `npx tsc --noEmit -p .` pass
- [ ] `cargo test` passes, if the Rust core changed
- [ ] The example app's self-test passes on each platform ticked above
- [ ] The bindings were regenerated with `scripts/build-*.sh`, if the Rust API changed

## Checklist

- [ ] The pull request is focused on one change
- [ ] Public API changes (options, defaults, errors) are updated in the README
- [ ] Changes that need an index rebuild (`ERR_TANTIVY_SCHEMA_MISMATCH`) or break the API are called out above, with a migration note
