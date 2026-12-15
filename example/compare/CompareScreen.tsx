import { useEffect, useState } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { cleanBenchFiles, formatBytes } from './engines';
import { buildKind, Latency, QualityResult, runQuality, runTiming, TimingResult } from './runner';

const SIZES = [1_000, 10_000, 50_000];

const ms = (n: number) => (n < 10 ? n.toFixed(2) : n < 100 ? n.toFixed(1) : n.toFixed(0));
const lat = (l?: Latency) =>
  l === undefined ? '…' : l === 'unsupported' ? 'no typos' : `${ms(l.p50)} / ${ms(l.p95)}\n${Math.round(l.withHits * 100)}% hit`;

const TIMING_ROWS: [string, (t: TimingResult) => string][] = [
  ['Index (ms)', (t) => (t.indexMs === undefined ? '…' : ms(t.indexMs))],
  ['Size on disk', (t) => `${formatBytes(t.sizeBytes ?? null)}${t.storage === 'disk' ? '' : '\n(saved JSON)'}`],
  ['Reopen (ms)', (t) => (t.reopenMs !== undefined ? ms(t.reopenMs) : t.note ? `failed: ${t.note.split('\n')[0]!.slice(0, 60)}` : '…')],
  ['Index lives in', (t) => (t.storage === 'disk' ? 'disk (mmap)' : 'JS heap')],
  ['Exact', (t) => lat(t.exact)],
  ['Typo', (t) => lat(t.typo)],
  ['Prefix', (t) => lat(t.prefix)],
];

export default function CompareScreen() {
  const [busy, setBusy] = useState<string | null>(null);
  const [quality, setQuality] = useState<QualityResult[]>([]);
  const [timing, setTiming] = useState<TimingResult[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    try {
      cleanBenchFiles();
    } catch {}
  }, []);

  const run = async (what: () => Promise<void>) => {
    setError(null);
    try {
      await what();
    } catch (e) {
      setError(String((e as Error).message ?? e));
    } finally {
      setBusy(null);
    }
  };

  const onQuality = () =>
    run(async () => {
      setBusy('quality');
      setQuality(await runQuality(setBusy));
    });
  const onTiming = (sizes: number[]) =>
    run(async () => {
      setBusy('timing');
      const fresh = await runTiming(sizes, setBusy);
      // Keep earlier runs of other sizes; a new run of a size replaces the old one.
      setTiming((prev) => [...prev.filter((t) => !sizes.includes(t.docs)), ...fresh].sort((a, b) => a.docs - b.docs));
    });

  const engines = quality.map((q) => q.engine);
  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Text style={styles.header}>Compare</Text>
      <Text style={[styles.small, styles.subtitle]}>
        expo-tantivy, SQLite FTS5 (expo-sqlite) and Orama on the same data and queries. {Platform.OS}, {buildKind} build.
      </Text>
      {buildKind === 'debug' ? (
        <Text testID="debug-banner" style={styles.warn}>
          Debug build: JavaScript runs unoptimised, which slows Orama far more than the native engines. Use a release build for
          timings.
        </Text>
      ) : null}

      <View style={styles.group}>
        <Text style={styles.groupHeader}>Result quality</Text>
        <Text style={styles.small}>
          10 notes, 14 queries. A case passes when the right note comes first (and filtered notes don't appear).
        </Text>
        <Btn testID="run-quality" label="Run quality cases" onPress={onQuality} disabled={!!busy} />
        {quality.length ? (
          <View testID="quality-table">
            <Row cells={['Query', ...engines]} head />
            {quality[0]!.cases.map((c, i) => (
              <Row
                key={c.name}
                cells={[`${c.name}\n${c.tests}`, ...quality.map((q) => q.cases[i]!)]}
              />
            ))}
            <Row
              cells={['Passed', ...quality.map((q) => `${q.cases.filter((c) => c.pass).length}/${q.cases.length}`)]}
              head
            />
          </View>
        ) : null}
      </View>

      <View style={styles.group}>
        <Text style={styles.groupHeader}>Speed and size</Text>
        <Text style={styles.small}>
          Generated notes (Zipf-distributed words, fixed seed). 200 queries per kind after 20 warm-up queries, timed from
          JavaScript. Latency is p50 / p95 in ms; the percentage is queries with at least one hit.
        </Text>
        <View style={styles.btnRow}>
          {SIZES.map((n) => (
            <Btn key={n} testID={`run-timing-${n}`} label={`${n / 1000}k`} onPress={() => onTiming([n])} disabled={!!busy} />
          ))}
          <Btn testID="run-timing-all" label="All" onPress={() => onTiming(SIZES)} disabled={!!busy} />
        </View>
        {[...new Set(timing.map((t) => t.docs))].map((n) => (
          <View key={n} testID={`timing-${n}`} style={styles.sizeBlock}>
            <Text style={styles.bold}>{n.toLocaleString()} notes</Text>
            <Row cells={['', ...timing.filter((t) => t.docs === n).map((t) => t.engine)]} head />
            {TIMING_ROWS.map(([label, cell]) => (
              <Row key={label} cells={[label, ...timing.filter((t) => t.docs === n).map((t) => (t.error ? `error: ${t.error}` : cell(t)))]} />
            ))}
          </View>
        ))}
      </View>

      <Text testID="compare-status" style={[styles.small, styles.status]}>
        {busy ? `Running: ${busy}…` : error ? `Error: ${error}` : 'Idle'}
      </Text>
    </ScrollView>
  );
}

function Btn({ label, onPress, disabled, testID }: { label: string; onPress: () => void; disabled?: boolean; testID?: string }) {
  return (
    <Pressable testID={testID} onPress={onPress} disabled={disabled} style={[styles.btn, disabled && styles.btnOff]}>
      <Text style={styles.btnText}>{label}</Text>
    </Pressable>
  );
}

type Cell = string | { pass: boolean; top: string[]; error?: string };
function Row({ cells, head }: { cells: Cell[]; head?: boolean }) {
  return (
    <View style={[styles.row, head && styles.rowHead]}>
      {cells.map((c, i) =>
        typeof c === 'string' ? (
          <Text key={i} style={[styles.cell, i === 0 && styles.cellFirst, head && styles.bold]}>
            {c}
          </Text>
        ) : (
          <Text key={i} style={[styles.cell, c.pass ? styles.pass : styles.fail]}>
            {c.pass ? '✓' : '✗'} {c.error ? 'error' : c.top.join(',') || '—'}
          </Text>
        ),
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  content: { paddingBottom: 60 },
  header: { fontSize: 30, marginHorizontal: 20, marginTop: 20 },
  small: { fontSize: 12, color: '#666', marginHorizontal: 0, marginBottom: 6 },
  warn: { margin: 20, marginBottom: 0, padding: 10, backgroundColor: '#fef3c7', borderRadius: 8, color: '#92400e', fontSize: 12 },
  group: { margin: 20, marginBottom: 0, backgroundColor: '#fff', borderRadius: 10, padding: 16 },
  groupHeader: { fontSize: 18, marginBottom: 6 },
  btnRow: { flexDirection: 'row', gap: 8, flexWrap: 'wrap' },
  btn: { backgroundColor: '#1d4ed8', paddingVertical: 8, paddingHorizontal: 14, borderRadius: 8, marginVertical: 8, alignSelf: 'flex-start' },
  btnOff: { opacity: 0.4 },
  btnText: { color: '#fff', fontWeight: '600' },
  row: { flexDirection: 'row', borderBottomWidth: StyleSheet.hairlineWidth, borderColor: '#ddd', paddingVertical: 4 },
  rowHead: { borderColor: '#999' },
  cell: { flex: 1, fontSize: 11, paddingHorizontal: 2 },
  cellFirst: { flex: 1.3 },
  bold: { fontWeight: '600' },
  pass: { color: '#137333' },
  fail: { color: '#c5221f' },
  status: { marginHorizontal: 20, marginTop: 12 },
  subtitle: { marginHorizontal: 20 },
  sizeBlock: { marginTop: 10 },
});
