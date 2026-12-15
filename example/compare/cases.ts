// Fixed quality cases on a small hand-written set. Each case names the document that must come
// first; filter cases also name documents that must not appear at all.

import type { BenchDoc } from './corpus';
import type { EngineQuery } from './engines';

const d = (s: string) => Date.parse(s);

export const QUALITY_DOCS: BenchDoc[] = [
  { id: '1', title: 'Budget meeting', body: 'We reviewed the quarterly budget and the hiring plan.', tags: ['work'], date: d('2026-11-02'), pinned: true },
  { id: '2', title: 'Holiday plans', body: 'Flights to Lisbon in March, then a train to Porto.', tags: ['personal'], date: d('2026-10-20'), pinned: false },
  { id: '3', title: 'Réunion produit', body: 'Les équipes ont présenté la feuille de route.', tags: ['work'], date: d('2026-12-01'), pinned: false },
  { id: '4', title: 'Running log', body: 'Ran 10 km along the river. Running in the cold is hard.', tags: ['personal'], date: d('2026-12-10'), pinned: false },
  { id: '5', title: 'Garden plan', body: 'Tomatoes by the fence, herbs near the kitchen door.', tags: ['personal'], date: d('2026-09-14'), pinned: false },
  { id: '6', title: 'Tokyo trip', body: 'Flights booked for April. Hotel near Shinjuku station.', tags: ['personal'], date: d('2026-12-05'), pinned: false },
  { id: '7', title: 'Quarterly review', body: 'Revenue grew; the team wants a bigger marketing spend.', tags: ['work'], date: d('2026-10-01'), pinned: false },
  { id: '8', title: 'Book notes', body: 'Finished a novel about a lighthouse keeper on a remote island.', tags: ['personal'], date: d('2026-08-22'), pinned: false },
  { id: '9', title: 'Car service', body: 'Oil change and new brake pads at the garage on Friday.', tags: ['personal'], date: d('2026-11-28'), pinned: false },
  { id: '10', title: 'Recipe ideas', body: 'Lemon pasta, roasted vegetables and a quick curry.', tags: ['personal'], date: d('2026-07-30'), pinned: false },
];

export type QualityCase = {
  name: string;
  /** What the case shows, in a few words. */
  tests: string;
  query: Omit<EngineQuery, 'limit'>;
  expectFirst: string;
  mustNotContain?: string[];
};

export const QUALITY_CASES: QualityCase[] = [
  { name: 'budget', tests: 'exact word', query: { text: 'budget', fuzzy: true, prefix: false }, expectFirst: '1' },
  { name: 'budjet', tests: '1 typo', query: { text: 'budjet', fuzzy: true, prefix: false }, expectFirst: '1' },
  { name: 'lighthuose', tests: 'swapped letters', query: { text: 'lighthuose', fuzzy: true, prefix: false }, expectFirst: '8' },
  { name: 'vegtables', tests: 'missing letter', query: { text: 'vegtables', fuzzy: true, prefix: false }, expectFirst: '10' },
  { name: 'meetings', tests: 'plural → singular, no loose typo match', query: { text: 'meetings', fuzzy: true, prefix: false }, expectFirst: '1', mustNotContain: ['10'] },
  { name: 'runs', tests: 'stemming', query: { text: 'runs', fuzzy: true, prefix: false }, expectFirst: '4' },
  { name: 'reunion', tests: 'accent folding', query: { text: 'reunion', fuzzy: true, prefix: false }, expectFirst: '3' },
  { name: 'lisb', tests: 'prefix', query: { text: 'lisb', fuzzy: false, prefix: true }, expectFirst: '2' },
  { name: 'train to po', tests: 'prefix after words', query: { text: 'train to po', fuzzy: false, prefix: true }, expectFirst: '2' },
  { name: 'river cold', tests: 'all words must match', query: { text: 'river cold', fuzzy: true, prefix: false }, expectFirst: '4' },
  { name: 'review', tests: 'title outranks body', query: { text: 'review', fuzzy: false, prefix: false }, expectFirst: '7' },
  { name: 'budget?!', tests: 'punctuation in input', query: { text: 'budget?!', fuzzy: true, prefix: false }, expectFirst: '1' },
  {
    name: 'plan + tag work',
    tests: 'keyword filter',
    query: { text: 'plan', fuzzy: false, prefix: false, filter: { tag: 'work' } },
    expectFirst: '1',
    mustNotContain: ['2', '5'],
  },
  {
    name: 'flights + after Nov 1',
    tests: 'date filter',
    query: { text: 'flights', fuzzy: false, prefix: false, filter: { dateGte: d('2026-11-01') } },
    expectFirst: '6',
    mustNotContain: ['2'],
  },
];
