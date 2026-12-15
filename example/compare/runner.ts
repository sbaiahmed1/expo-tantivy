import { Platform } from 'react-native';

import { QUALITY_CASES, QUALITY_DOCS } from './cases';
import { BenchQuery, generateCorpus, generateQueries } from './corpus';
import { ALL_ENGINES, Engine, now } from './engines';

export type CaseResult = { name: string; tests: string; pass: boolean; top: string[]; error?: string };
export type QualityResult = { engine: string; cases: CaseResult[] };

export type Latency = { p50: number; p95: number; withHits: number } | 'unsupported';
export type TimingResult = {
  engine: string;
  docs: number;
  storage: Engine['storage'];
  indexMs?: number;
  sizeBytes?: number | null;
  reopenMs?: number;
  /** Why size or cold open could not be measured. */
  note?: string;
  exact?: Latency;
  typo?: Latency;
  prefix?: Latency;
  error?: string;
};

const BATCH = 2000;
const QUERIES = 200;
const WARMUP = 20;
const LIMIT = 20;

export const buildKind = __DEV__ ? 'debug' : 'release';

function percentile(sorted: number[], p: number): number {
  const i = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[i]!;
}

export async function runQuality(onProgress: (s: string) => void): Promise<QualityResult[]> {
  const out: QualityResult[] = [];
  for (const make of ALL_ENGINES) {
    const engine = make();
    onProgress(`quality: ${engine.name}`);
    const cases: CaseResult[] = [];
    try {
      await engine.build(QUALITY_DOCS, BATCH);
      for (const c of QUALITY_CASES) {
        try {
          const top = await engine.search({ ...c.query, limit: 5 });
          const pass = top[0] === c.expectFirst && !(c.mustNotContain ?? []).some((id) => top.includes(id));
          cases.push({ name: c.name, tests: c.tests, pass, top: top.slice(0, 3) });
        } catch (e) {
          cases.push({ name: c.name, tests: c.tests, pass: false, top: [], error: String((e as Error).message ?? e) });
        }
      }
    } finally {
      await engine.dispose();
    }
    out.push({ engine: engine.name, cases });
  }
  console.log(`[bench] quality ${Platform.OS} ${buildKind} ${JSON.stringify(out)}`);
  return out;
}

async function measure(engine: Engine, queries: BenchQuery[], fuzzy: boolean): Promise<Latency> {
  const run = (q: BenchQuery) => engine.search({ text: q.text, fuzzy, prefix: q.prefix, limit: LIMIT });
  for (const q of queries.slice(0, WARMUP)) await run(q);
  const times: number[] = [];
  let withHits = 0;
  for (const q of queries) {
    const t0 = now();
    const ids = await run(q);
    times.push(now() - t0);
    if (ids.length > 0) withHits++;
  }
  times.sort((a, b) => a - b);
  return { p50: percentile(times, 50), p95: percentile(times, 95), withHits: withHits / queries.length };
}

export async function runTiming(sizes: number[], onProgress: (s: string) => void): Promise<TimingResult[]> {
  const queries = generateQueries(QUERIES);
  const out: TimingResult[] = [];
  for (const size of sizes) {
    onProgress(`generating ${size.toLocaleString()} docs`);
    await new Promise((r) => setTimeout(r, 0));
    const docs = generateCorpus(size);
    for (const make of ALL_ENGINES) {
      const engine = make();
      const r: TimingResult = { engine: engine.name, docs: size, storage: engine.storage };
      try {
        onProgress(`${engine.name}: indexing ${size.toLocaleString()}`);
        r.indexMs = await engine.build(docs, BATCH);
        onProgress(`${engine.name}: reopening ${size.toLocaleString()}`);
        try {
          r.sizeBytes = await engine.size();
          r.reopenMs = await engine.reopen({ text: queries.exact[0]!.text, fuzzy: false, prefix: false, limit: LIMIT });
        } catch (e) {
          r.note = String((e as Error).message ?? e);
        }
        onProgress(`${engine.name}: querying ${size.toLocaleString()}`);
        r.exact = await measure(engine, queries.exact, false);
        r.typo = engine.hasTypoTolerance ? await measure(engine, queries.typo, true) : 'unsupported';
        r.prefix = await measure(engine, queries.prefix, false);
      } catch (e) {
        r.error = String((e as Error).message ?? e);
      } finally {
        await engine.dispose().catch(() => {});
      }
      out.push(r);
      console.log(`[bench] timing ${Platform.OS} ${buildKind} ${JSON.stringify(r)}`);
    }
  }
  return out;
}
