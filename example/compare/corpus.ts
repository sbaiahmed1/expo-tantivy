// Seeded corpus and query generator for the timing runs. The same seed always gives the same
// documents and queries, so runs on different devices and builds compare like for like.
//
// Words follow a Zipf distribution, like natural text: a few words are very common, most are
// rare. Uniform sampling would give every word a tiny posting list and make all engines look
// instant.

export type BenchDoc = {
  id: string;
  title: string;
  body: string;
  tags: string[];
  date: number;
  pinned: boolean;
};

export type BenchQuery = {
  text: string;
  /** The last word is a prefix (search-as-you-type). */
  prefix: boolean;
  /** The text contains a typo; only engines with typo tolerance can find the intended word. */
  typo: boolean;
};

// mulberry32: small, fast, good enough for test data.
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const ONSETS = ['b', 'br', 'c', 'ch', 'd', 'f', 'g', 'gr', 'h', 'j', 'k', 'l', 'm', 'n', 'p', 'pl', 'r', 's', 'st', 't', 'tr', 'v', 'w', 'z'];
const VOWELS = ['a', 'e', 'i', 'o', 'u', 'ai', 'ea', 'ou'];
const CODAS = ['', '', 'n', 'r', 'l', 's', 't', 'm', 'nd', 'rt'];

const VOCAB_SIZE = 6000;
const TAGS = ['work', 'personal', 'travel', 'health', 'finance', 'family', 'ideas', 'reading', 'music', 'sport', 'food', 'home'];

function buildVocabulary(rand: () => number): string[] {
  const words = new Set<string>();
  const pick = <T,>(xs: T[]) => xs[Math.floor(rand() * xs.length)]!;
  while (words.size < VOCAB_SIZE) {
    const syllables = 1 + Math.floor(rand() * 3) + (rand() < 0.3 ? 1 : 0);
    let w = '';
    for (let s = 0; s < syllables; s++) w += pick(ONSETS) + pick(VOWELS) + pick(CODAS);
    if (w.length >= 3) words.add(w);
  }
  return [...words];
}

class Zipf {
  private cdf: Float64Array;
  constructor(n: number, s = 1.07) {
    this.cdf = new Float64Array(n);
    let sum = 0;
    for (let i = 0; i < n; i++) this.cdf[i] = sum += 1 / Math.pow(i + 1, s);
    for (let i = 0; i < n; i++) this.cdf[i]! /= sum;
  }
  /** A word rank, 0 = most common. */
  sample(r: number): number {
    let lo = 0;
    let hi = this.cdf.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.cdf[mid]! < r) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }
}

const SEED = 20261215;
let cached: { vocab: string[]; zipf: Zipf } | undefined;
function shared() {
  if (!cached) cached = { vocab: buildVocabulary(rng(SEED)), zipf: new Zipf(VOCAB_SIZE) };
  return cached;
}

export function generateCorpus(count: number): BenchDoc[] {
  const { vocab, zipf } = shared();
  const rand = rng(SEED + 1);
  const words = (n: number) => {
    const out: string[] = [];
    for (let i = 0; i < n; i++) out.push(vocab[zipf.sample(rand())]!);
    return out;
  };
  const start = Date.UTC(2020, 0, 1);
  const span = Date.UTC(2026, 11, 1) - start;
  const docs: BenchDoc[] = [];
  for (let i = 0; i < count; i++) {
    const title = words(3 + Math.floor(rand() * 5));
    title[0] = title[0]!.charAt(0).toUpperCase() + title[0]!.slice(1);
    const body = words(40 + Math.floor(rand() * 80)).join(' ') + '.';
    const tags = [TAGS[Math.floor(rand() * TAGS.length)]!];
    if (rand() < 0.3) tags.push(TAGS[Math.floor(rand() * TAGS.length)]!);
    docs.push({
      id: `d${i}`,
      title: title.join(' '),
      body,
      tags: [...new Set(tags)],
      date: start + Math.floor(rand() * span),
      pinned: rand() < 0.1,
    });
  }
  return docs;
}

function addTypo(word: string, rand: () => number): string {
  // One substitution away from the middle of the word, so prefixes stay intact.
  const i = 1 + Math.floor(rand() * (word.length - 2));
  const letters = 'abcdefghijklmnopqrstuvwxyz';
  let c = word[i]!;
  while (c === word[i]) c = letters[Math.floor(rand() * letters.length)]!;
  return word.slice(0, i) + c + word.slice(i + 1);
}

/**
 * A fixed query mix: single common words, two-word queries, rare words and prefixes, each in an
 * exact and a one-typo form.
 */
export function generateQueries(count: number): { exact: BenchQuery[]; typo: BenchQuery[]; prefix: BenchQuery[] } {
  const { vocab } = shared();
  const rand = rng(SEED + 2);
  const rank = (lo: number, hi: number) => vocab[lo + Math.floor(rand() * (hi - lo))]!;
  const exact: BenchQuery[] = [];
  const typo: BenchQuery[] = [];
  const prefix: BenchQuery[] = [];
  for (let i = 0; i < count; i++) {
    const kind = i % 4;
    let ws: string[];
    if (kind === 0) ws = [rank(10, 300)]; // common
    else if (kind === 1) ws = [rank(20, 800), rank(20, 800)]; // two words
    else if (kind === 2) ws = [rank(1500, VOCAB_SIZE)]; // rare
    else ws = [rank(100, 2000)];
    exact.push({ text: ws.join(' '), prefix: false, typo: false });
    typo.push({
      text: ws.map((w) => (w.length >= 5 ? addTypo(w, rand) : w)).join(' '),
      prefix: false,
      typo: true,
    });
    const p = rank(50, 1500);
    prefix.push({ text: p.slice(0, Math.max(3, Math.ceil(p.length / 2))), prefix: true, typo: false });
  }
  return { exact, typo, prefix };
}
