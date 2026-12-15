// Three search engines behind one interface, each set up the way its own docs recommend.
//
// - expo-tantivy: Rust, native thread, index on disk.
// - SQLite FTS5 (expo-sqlite): native, index on disk. Porter stemming, diacritics folded,
//   `term*` for prefixes, bm25 with the title weighted 2x. No typo tolerance: FTS5 has none.
// - Orama: pure JavaScript, index in JS memory, runs on the JS thread. English stemming,
//   tolerance for typos, title boosted 2x.
//
// Every engine ANDs the words of a query, returns the same stored fields, and is timed from JS
// around the awaited call, so bridge and parsing costs count for everyone.

import { create, insertMultiple, load, save, search as oramaSearch } from '@orama/orama';
import { Directory, File, Paths } from 'expo-file-system';
import { openIndex, SearchIndex } from 'expo-tantivy';
import * as SQLite from 'expo-sqlite';

import type { BenchDoc } from './corpus';

export type EngineQuery = {
  text: string;
  /** Typo tolerance wanted. Engines that have none ignore it. */
  fuzzy: boolean;
  /** Treat the last word as a prefix. */
  prefix: boolean;
  limit: number;
  filter?: { tag?: string; dateGte?: number };
};

export type Engine = {
  name: string;
  /** Where the index lives while searching. */
  storage: 'disk' | 'JS heap';
  hasTypoTolerance: boolean;
  /** Index the documents and make them searchable. Returns the time spent, in ms. */
  build(docs: BenchDoc[], batchSize: number): Promise<number>;
  search(q: EngineQuery): Promise<string[]>;
  /** Bytes the index takes on disk. For Orama: the size of its saved (serialized) index. */
  size(): Promise<number | null>;
  /**
   * Close the index, open it again and run one search. Returns the time spent, in ms. This runs
   * in a warm process with a warm file cache, so a real cold start is slower. For Orama, it
   * means reading its saved JSON from a file and loading it.
   */
  reopen(probe: EngineQuery): Promise<number>;
  dispose(): Promise<void>;
};

export const now = () => performance.now();
const yieldToUI = () => new Promise<void>((r) => setTimeout(r, 0));

/** The words of a query, split the same way for every engine. */
export function words(text: string): string[] {
  return text.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}

/** Tantivy's 'auto' rule: no typos up to 3 letters, 1 up to 7, then 2. */
export function autoTypos(word: string): number {
  return word.length <= 3 ? 0 : word.length <= 7 ? 1 : 2;
}

function benchDir(name: string): Directory {
  const dir = new Directory(Paths.document, 'bench', name);
  if (dir.exists) dir.delete();
  dir.create({ intermediates: true });
  return dir;
}

function directorySize(dir: Directory): number {
  let total = 0;
  for (const entry of dir.list()) {
    total += entry instanceof Directory ? directorySize(entry) : (entry.size ?? 0);
  }
  return total;
}

// ---------------------------------------------------------------------------------------------

const TANTIVY_SCHEMA = {
  id: { type: 'id' },
  title: { type: 'text', stored: true, boost: 2, language: 'en' },
  body: { type: 'text', stored: true, language: 'en' },
  tags: { type: 'keyword', stored: true },
  date: { type: 'date', stored: true },
  pinned: { type: 'bool', stored: true },
} as const;

/** `fullWordTypos: false` is the stems-only variant, to measure what the full-word copy costs. */
function makeTantivyEngine(fullWordTypos: boolean): Engine {
  const schema = {
    ...TANTIVY_SCHEMA,
    title: { ...TANTIVY_SCHEMA.title, fullWordTypos },
    body: { ...TANTIVY_SCHEMA.body, fullWordTypos },
  };
  let dir: Directory | undefined;
  let index: SearchIndex<BenchDoc> | undefined;
  return {
    name: fullWordTypos ? 'expo-tantivy' : 'expo-tantivy (stems only)',
    storage: 'disk',
    hasTypoTolerance: true,
    async build(docs, batchSize) {
      dir = benchDir(fullWordTypos ? 'tantivy' : 'tantivy-stems');
      index = await openIndex<BenchDoc>({ path: dir.uri, schema });
      const t0 = now();
      for (let i = 0; i < docs.length; i += batchSize) {
        await index.upsert(docs.slice(i, i + batchSize));
      }
      await index.commit();
      return now() - t0;
    },
    async search(q) {
      const filter: Record<string, string | { gte: number }> = {};
      if (q.filter?.tag) filter.tags = q.filter.tag;
      if (q.filter?.dateGte !== undefined) filter.date = { gte: q.filter.dateGte };
      const r = await index!.search({
        query: q.text,
        fuzzy: q.fuzzy ? 'auto' : 'off',
        prefix: q.prefix,
        limit: q.limit,
        filter,
      });
      return r.hits.map((h) => h.id);
    },
    async size() {
      return dir ? directorySize(dir) : null;
    },
    async reopen(probe) {
      await index!.close();
      const t0 = now();
      index = await openIndex<BenchDoc>({ path: dir!.uri, schema });
      await this.search(probe);
      return now() - t0;
    },
    async dispose() {
      if (index) await index.destroy();
      index = undefined;
      if (dir?.exists) dir.delete();
    },
  };
}

// ---------------------------------------------------------------------------------------------

/** An FTS5 MATCH expression: every word quoted (so punctuation can't break the syntax), ANDed. */
export function ftsMatch(text: string, prefix: boolean): string | null {
  const ws = words(text);
  if (ws.length === 0) return null;
  return ws
    .map((w, i) => {
      const quoted = `"${w.replace(/"/g, '""')}"`;
      return prefix && i === ws.length - 1 ? `${quoted}*` : quoted;
    })
    .join(' ');
}

export function sqliteEngine(): Engine {
  let db: SQLite.SQLiteDatabase | undefined;
  let dir: Directory | undefined;
  return {
    name: 'SQLite FTS5',
    storage: 'disk',
    hasTypoTolerance: false,
    async build(docs, batchSize) {
      dir = benchDir('sqlite');
      db = await SQLite.openDatabaseAsync('bench.db', undefined, dir.uri.replace(/^file:\/\//, ''));
      await db.execAsync(`
        PRAGMA journal_mode = WAL;
        CREATE TABLE docs (rid INTEGER PRIMARY KEY, id TEXT UNIQUE NOT NULL, title TEXT, body TEXT,
                           tags TEXT, date INTEGER, pinned INTEGER);
        CREATE VIRTUAL TABLE docs_fts USING fts5(title, body, content='docs', content_rowid='rid',
                           tokenize='porter unicode61 remove_diacritics 2');
      `);
      const t0 = now();
      // One call per batch: the batch goes in as one JSON array and SQLite unpacks it with
      // json_each, so the cost is SQLite's, not one bridge call per row.
      await db.withExclusiveTransactionAsync(async (tx) => {
        for (let i = 0; i < docs.length; i += batchSize) {
          const json = JSON.stringify(docs.slice(i, i + batchSize));
          await tx.runAsync(
            `INSERT INTO docs (id, title, body, tags, date, pinned)
             SELECT value->>'id', value->>'title', value->>'body', value->>'tags', value->>'date',
                    CASE WHEN value->>'pinned' THEN 1 ELSE 0 END
             FROM json_each(?)`,
            json,
          );
        }
        await tx.runAsync(`INSERT INTO docs_fts (rowid, title, body) SELECT rid, title, body FROM docs`);
      });
      return now() - t0;
    },
    async search(q) {
      const match = ftsMatch(q.text, q.prefix);
      const where: string[] = [];
      const params: (string | number)[] = [];
      if (match) {
        where.push('docs_fts MATCH ?');
        params.push(match);
      }
      if (q.filter?.tag) {
        where.push(`EXISTS (SELECT 1 FROM json_each(d.tags) WHERE value = ?)`);
        params.push(q.filter.tag);
      }
      if (q.filter?.dateGte !== undefined) {
        where.push('d.date >= ?');
        params.push(q.filter.dateGte);
      }
      params.push(q.limit);
      const sql = match
        ? `SELECT d.id, d.title, d.body, d.tags, d.date, d.pinned FROM docs_fts JOIN docs d ON d.rid = docs_fts.rowid
           WHERE ${where.join(' AND ')} ORDER BY bm25(docs_fts, 2.0, 1.0) LIMIT ?`
        : `SELECT d.id, d.title, d.body, d.tags, d.date, d.pinned FROM docs d
           ${where.length ? 'WHERE ' + where.join(' AND ') : ''} LIMIT ?`;
      const rows = await db!.getAllAsync<{ id: string }>(sql, params);
      return rows.map((r) => r.id);
    },
    async size() {
      if (!db || !dir) return null;
      await db.execAsync('PRAGMA wal_checkpoint(TRUNCATE);');
      return directorySize(dir);
    },
    async reopen(probe) {
      await db!.closeAsync();
      const t0 = now();
      db = await SQLite.openDatabaseAsync('bench.db', undefined, dir!.uri.replace(/^file:\/\//, ''));
      await this.search(probe);
      return now() - t0;
    },
    async dispose() {
      await db?.closeAsync();
      db = undefined;
      if (dir?.exists) dir.delete();
    },
  };
}

// ---------------------------------------------------------------------------------------------

const ORAMA_SCHEMA = {
  id: 'string',
  title: 'string',
  body: 'string',
  tags: 'enum[]',
  date: 'number',
  pinned: 'boolean',
} as const;

export function oramaEngine(): Engine {
  // No sort index: none of the engines sorts by field here, and Orama builds one by default.
  const newDb = () =>
    create({
      schema: ORAMA_SCHEMA,
      sort: { enabled: false },
      components: { tokenizer: { language: 'english' as const, stemming: true } },
    });
  let db: ReturnType<typeof newDb> | undefined;
  let dir: Directory | undefined;
  let saved: File | undefined;
  return {
    name: 'Orama',
    storage: 'JS heap',
    hasTypoTolerance: true,
    async build(docs, batchSize) {
      dir = benchDir('orama');
      let spent = 0;
      let t0 = now();
      db = newDb();
      spent += now() - t0;
      // Orama runs on the JS thread; give the UI a frame between batches. Only the insert calls
      // are timed.
      for (let i = 0; i < docs.length; i += batchSize) {
        t0 = now();
        await insertMultiple(db, docs.slice(i, i + batchSize), batchSize);
        spent += now() - t0;
        await yieldToUI();
      }
      return spent;
    },
    async search(q) {
      const ws = words(q.text);
      const where: Record<string, unknown> = {};
      if (q.filter?.tag) where.tags = { containsAll: [q.filter.tag] };
      if (q.filter?.dateGte !== undefined) where.date = { gte: q.filter.dateGte };
      const r = await oramaSearch(db!, {
        term: ws.join(' '),
        properties: ['title', 'body'],
        boost: { title: 2 },
        // Orama has one tolerance per query; use tantivy's rule for its longest word.
        tolerance: q.fuzzy ? Math.max(0, ...ws.map(autoTypos)) : 0,
        // No `exact`: in Orama it is not "whole words only" but a case-sensitive filter on the
        // original text, which defeats stemming ("flights" would miss "Flights"). Orama always
        // matches words as prefixes, so it does a little more work than the others here.
        // 0: every word must match, like the other two.
        threshold: 0,
        limit: q.limit,
        where: where as never,
      });
      return r.hits.map((h) => h.document.id as string);
    },
    async size() {
      // What an app has to store to skip re-indexing at the next launch, saved the simple way:
      // save() and one JSON string. Not timed.
      saved = new File(dir!, 'index.json');
      await saved.write(JSON.stringify(save(db!)));
      return saved.size ?? null;
    },
    async reopen(probe) {
      // Builds a second database before dropping the first, so a failure (a saved index too
      // big for one JS string, say) leaves the engine searchable.
      const t0 = now();
      const raw = JSON.parse(await saved!.text());
      const fresh = newDb();
      load(fresh, raw);
      db = fresh;
      await this.search(probe);
      return now() - t0;
    },
    async dispose() {
      db = undefined;
      if (dir?.exists) dir.delete();
    },
  };
}

export const tantivyEngine = () => makeTantivyEngine(true);
export const tantivyStemsOnlyEngine = () => makeTantivyEngine(false);

export const ALL_ENGINES = [tantivyEngine, tantivyStemsOnlyEngine, sqliteEngine, oramaEngine];

/** Remove whatever an interrupted run left behind. */
export function cleanBenchFiles() {
  const dir = new Directory(Paths.document, 'bench');
  if (dir.exists) dir.delete();
}

export function formatBytes(n: number | null): string {
  if (n === null) return 'n/a';
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}
