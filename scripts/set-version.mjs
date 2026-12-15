#!/usr/bin/env node
// Sets the version everywhere it's written: package.json (read by the podspec), the Android
// module, the Rust crate and its lockfile. The Rust version is compiled into the binaries and
// reported by libraryVersion(), so set it before building them.
//
// Usage: node scripts/set-version.mjs 1.2.3
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const version = process.argv[2];
if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version ?? '')) {
  console.error(`Usage: set-version.mjs <version>, such as 1.2.3 or 1.2.3-beta.0 (got ${version})`);
  process.exit(1);
}

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

// Each edit must match exactly once, so a changed file fails loudly instead of being skipped.
function edit(file, pattern, replace) {
  const path = join(root, file);
  const text = readFileSync(path, 'utf8');
  const matches = text.match(new RegExp(pattern.source, pattern.flags.replace('g', '') + 'g')) ?? [];
  if (matches.length !== 1) {
    console.error(`${file}: expected one match for ${pattern}, found ${matches.length}`);
    process.exit(1);
  }
  writeFileSync(path, text.replace(pattern, replace));
}

edit('package.json', /^  "version": "[^"]*",$/m, `  "version": "${version}",`);
edit('android/build.gradle', /^version = '[^']*'$/m, `version = '${version}'`);
edit('android/build.gradle', /^(\s*)versionName "[^"]*"$/m, `$1versionName "${version}"`);
edit('rust/Cargo.toml', /^version = "[^"]*"$/m, `version = "${version}"`);
edit('rust/Cargo.lock', /(\nname = "expo-tantivy"\nversion = )"[^"]*"/, `$1"${version}"`);

console.log(`Set the version to ${version}.`);
