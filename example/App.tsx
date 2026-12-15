import { deleteIndex, isTantivyError, libraryVersion, openIndex, SearchHit, SearchIndex, TantivyErrorCode } from 'expo-tantivy';
import { useEffect, useRef, useState } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import CompareScreen from './compare/CompareScreen';

type Note = { id: string; title: string; body: string; tags?: string[]; date?: number | Date; pinned?: boolean };

const NOTES: Note[] = [
  { id: '1', title: 'Budget meeting', body: 'We reviewed the quarterly budget and the hiring plan.', tags: ['work'], date: new Date('2026-11-02'), pinned: true },
  { id: '2', title: 'Holiday plans', body: 'Flights to Lisbon in March, then a train to Porto.', tags: ['personal'], date: new Date('2026-10-20') },
  { id: '3', title: 'Réunion produit', body: 'Les équipes ont présenté la feuille de route.', tags: ['work'], date: new Date('2026-12-01') },
  { id: '4', title: 'Running log', body: 'Ran 10 km along the river. Running in the cold is hard.', tags: ['personal'], date: new Date('2026-12-10') },
];

const SCHEMA = {
  id: { type: 'id' },
  title: { type: 'text', stored: true, boost: 2, language: 'en' },
  body: { type: 'text', stored: true, language: 'en' },
  tags: { type: 'keyword', stored: true },
  date: { type: 'date', stored: true },
  pinned: { type: 'bool', stored: true },
} as const;

type Check = { name: string; ok: boolean; detail?: string };

async function selfTest(): Promise<{ index: SearchIndex<Note>; checks: Check[] }> {
  const checks: Check[] = [];
  const check = (name: string, ok: boolean, detail?: string) => checks.push({ name, ok, detail });

  // No deleteIndex first: after a JS reload this open meets the writer the previous JS runtime
  // left behind, which the module must hand over instead of failing with ERR_TANTIVY_LOCKED.
  // An index made with an older schema is rejected; the notes are rebuilt below anyway, so start over.
  const open = () => openIndex<Note>({ path: 'example/notes', schema: { ...SCHEMA } });
  const index = await open().catch(async (e) => {
    if (!isTantivyError(e, TantivyErrorCode.SchemaMismatch)) throw e;
    await deleteIndex('example/notes');
    return open();
  });
  check('open (takes over a writer left by a reload)', true, index.path);
  await index.clear();
  await index.commit();
  check('clear', (await index.count()) === 0);

  check('upsert 4', (await index.upsert(NOTES)) === 4);
  check('invisible before commit', (await index.count()) === 0);
  await index.commit();
  check('4 after commit', (await index.count()) === 4);

  const typo = await index.search({ query: 'budjet', highlight: { fields: ['body'] } });
  const hl = typo.hits[0]?.highlights.body;
  check('typo "budjet" finds 1', typo.hits[0]?.id === '1', `${typo.tookMs.toFixed(2)} ms`);
  check('highlight ranges', !!hl && hl.ranges.length > 0 && hl.text.slice(...hl.ranges[0]!) === 'budget', hl?.text);

  const accents = await index.search({ query: 'reunion' });
  check('accent folding "reunion"', accents.hits[0]?.id === '3');

  const prefix = await index.search({ query: 'lisb', prefix: true, fuzzy: 'off' });
  check('prefix "lisb"', prefix.hits[0]?.id === '2');

  const filtered = await index.search({ query: '', filter: { tags: 'work', date: { gte: new Date('2026-11-15') } } });
  check('filters keyword + date', filtered.total === 1 && filtered.hits[0]?.id === '3');

  const pinned = await index.search({ query: '', filter: { pinned: true } });
  check('bool filter', pinned.total === 1 && pinned.hits[0]?.doc.title === 'Budget meeting');

  try {
    await index.upsert({ id: '', title: 'no id', body: '' });
    check('bad doc rejects', false);
  } catch (e) {
    check('bad doc rejects with code', isTantivyError(e, TantivyErrorCode.InvalidDocument), (e as Error).message);
  }

  try {
    await index.search({ query: 'x', fields: ['nope'] });
    check('unknown field rejects', false);
  } catch (e) {
    check('unknown field rejects with code', isTantivyError(e, TantivyErrorCode.InvalidQuery));
  }

  try {
    await openIndex<Note>({ path: 'example/notes', schema: { ...SCHEMA } });
    check('second open in this runtime rejects', false);
  } catch (e) {
    check('second open in this runtime rejects with LOCKED', isTantivyError(e, TantivyErrorCode.Locked));
  }
  await index.upsert(NOTES[0]!);
  await index.commit();
  check('first handle still writes', (await index.count()) === 4);

  const scratch = await openIndex({ path: 'example/scratch', schema: { id: { type: 'id' } } });
  await scratch.close();
  const reopened = await openIndex({ path: 'example/scratch', schema: { id: { type: 'id' } } });
  check('reopen after close()', true);
  await reopened.destroy();

  // `index` keeps its writer on purpose: the next JS reload must take it over.
  return { index, checks };
}

export default function App() {
  const [tab, setTab] = useState<'selftest' | 'compare'>('selftest');
  // Both screens stay mounted: unmounting the self-test would drop its open index, and opening it
  // again in the same runtime is rejected with ERR_TANTIVY_LOCKED by design.
  return (
    <View style={styles.container}>
      <View style={styles.tabs}>
        {(['selftest', 'compare'] as const).map((t) => (
          <Pressable key={t} testID={`tab-${t}`} onPress={() => setTab(t)} style={[styles.tab, tab === t && styles.tabOn]}>
            <Text style={[styles.tabText, tab === t && styles.tabTextOn]}>{t === 'selftest' ? 'Self-test' : 'Compare'}</Text>
          </Pressable>
        ))}
      </View>
      <View style={[styles.fill, tab !== 'selftest' && styles.hidden]}>
        <SelfTestScreen />
      </View>
      <View style={[styles.fill, tab !== 'compare' && styles.hidden]}>
        <CompareScreen />
      </View>
    </View>
  );
}

// One self-test (and one open index) per JS runtime. Android can recreate the activity and remount
// this screen; a second openIndex on the same folder would then be rejected with
// ERR_TANTIVY_LOCKED, so remounts reuse the first run and its handle.
let selfTestOnce: ReturnType<typeof selfTest> | undefined;

function SelfTestScreen() {
  const [checks, setChecks] = useState<Check[]>([]);
  const [error, setError] = useState<string>();
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<SearchHit<Note>[]>([]);
  const [took, setTook] = useState(0);
  const index = useRef<SearchIndex<Note>>(undefined);

  useEffect(() => {
    selfTestOnce ??= selfTest();
    selfTestOnce
      .then((r) => {
        index.current = r.index;
        setChecks(r.checks);
        // Also in the Metro log, so the result can be read without the screen.
        const failed = r.checks.filter((c) => !c.ok).map((c) => c.name);
        console.log(`[selftest] ${Platform.OS} ${r.checks.length - failed.length}/${r.checks.length} passed`, failed);
      })
      .catch((e) => {
        console.log('[selftest] error', (e as { code?: string }).code, String(e));
        setError(`${(e as { code?: string }).code ?? ''} ${String(e)}`);
      });
  }, []);

  useEffect(() => {
    if (!index.current) return;
    index.current
      .search({ query, prefix: true, highlight: { fields: ['body'], maxChars: 80 } })
      .then((r) => {
        setHits(r.hits);
        setTook(r.tookMs);
      })
      .catch(() => {});
  }, [query, checks]);

  const passed = checks.filter((c) => c.ok).length;
  return (
    <View style={styles.fill}>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <Text style={styles.header}>expo-tantivy</Text>
        <Text style={styles.small}>{libraryVersion()}</Text>

        <View style={styles.group}>
          <Text testID="selftest-summary" style={styles.groupHeader}>
            {error ? `Self-test error: ${error}` : checks.length ? `Self-test: ${passed}/${checks.length} passed` : 'Self-test: running…'}
          </Text>
          {checks.map((c) => (
            <Text key={c.name} style={[styles.check, !c.ok && styles.fail]}>
              {c.ok ? '✓' : '✗'} {c.name}
              {c.detail ? <Text style={styles.small}>  {c.detail}</Text> : null}
            </Text>
          ))}
        </View>

        <View style={styles.group}>
          <TextInput
            testID="search-input"
            style={styles.input}
            placeholder="Search notes (try “budjet” or “runn”)"
            value={query}
            onChangeText={setQuery}
            autoCorrect={false}
            autoCapitalize="none"
          />
          <Text testID="search-summary" style={styles.small}>
            {hits.length} hits in {took.toFixed(2)} ms
          </Text>
          {hits.map((h) => (
            <View key={h.id} style={styles.hit}>
              <Text style={styles.hitTitle}>{h.doc.title}</Text>
              <Highlighted text={h.highlights.body?.text ?? h.doc.body} ranges={h.highlights.body?.ranges ?? []} />
            </View>
          ))}
        </View>
      </ScrollView>
    </View>
  );
}

function Highlighted({ text, ranges }: { text: string; ranges: [number, number][] }) {
  const parts: React.ReactNode[] = [];
  let at = 0;
  ranges.forEach(([s, e], i) => {
    if (s > at) parts.push(text.slice(at, s));
    parts.push(<Text key={i} style={styles.mark}>{text.slice(s, e)}</Text>);
    at = e;
  });
  parts.push(text.slice(at));
  return <Text>{parts}</Text>;
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#eee', paddingTop: 50 },
  fill: { flex: 1 },
  hidden: { display: 'none' },
  tabs: { flexDirection: 'row', marginHorizontal: 20, backgroundColor: '#ddd', borderRadius: 8, padding: 2 },
  tab: { flex: 1, paddingVertical: 8, borderRadius: 6, alignItems: 'center' },
  tabOn: { backgroundColor: '#fff' },
  tabText: { color: '#555' },
  tabTextOn: { color: '#000', fontWeight: '600' },
  content: { paddingBottom: 40 },
  header: { fontSize: 30, marginHorizontal: 20, marginTop: 20 },
  small: { fontSize: 12, color: '#666', marginHorizontal: 20 },
  group: { margin: 20, marginBottom: 0, backgroundColor: '#fff', borderRadius: 10, padding: 16 },
  groupHeader: { fontSize: 18, marginBottom: 10 },
  check: { fontSize: 14, color: '#137333', marginVertical: 1 },
  fail: { color: '#c5221f' },
  input: { borderWidth: 1, borderColor: '#ccc', borderRadius: 8, padding: 10, fontSize: 16, marginBottom: 8 },
  hit: { marginTop: 12 },
  hitTitle: { fontWeight: '600', marginBottom: 2 },
  mark: { backgroundColor: '#fde68a' },
});
