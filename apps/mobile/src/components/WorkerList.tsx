import { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useT } from '../i18n';
import { formatWorkerElapsed, isLiveWorker, workerActivityPreview, workerElapsedMs, workerEngineName, workerKindKey, workerListItems, workerPstackRow, workerStatusKey } from '../lib/workers';
import { shortTime } from '../lib/time';
import type { Bot, Worker } from '../protocol';
import { Text } from './Text';
import { radius, useTheme, type Theme } from './theme';

export function useWorkerNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), active ? 1000 : 30_000);
    return () => clearInterval(timer);
  }, [active]);
  return now;
}

function workerStatusColor(status: Worker['status'], t: Theme): string {
  switch (status) {
    case 'running':
      return t.accentBlue;
    case 'waiting':
    case 'needs-input':
    case 'stale':
      return t.warn;
    case 'blocked':
    case 'failed':
      return t.danger;
    case 'done':
      return t.success;
    case 'queued':
    case 'cancelled':
      return t.textTertiary;
  }
}

export function WorkerSectionHeader({ section }: { section: 'active' | 'finished' }) {
  const { t: tr } = useT();
  return (
    <Text variant="footnote" weight="semibold" tone="tertiary" style={styles.section}>
      {tr(section === 'active' ? 'worker.section.active' : 'worker.section.finished')}
    </Text>
  );
}

export function WorkerRowView({
  worker,
  bots,
  now,
}: {
  worker: Worker;
  bots: Readonly<Record<string, Bot>>;
  now: number;
}) {
  const t = useTheme();
  const { t: tr } = useT();
  const live = isLiveWorker(worker);
  const color = workerStatusColor(worker.status, t);
  const when = live
    ? formatWorkerElapsed(workerElapsedMs(worker, now), tr)
    : tr('worker.updated', { time: shortTime(worker.updatedAt) });
  const botName = bots[worker.bot]?.name;
  const kind = tr(workerKindKey(worker.kind));
  const engine = workerEngineName(worker.engine);
  const meta = [botName, kind, engine].filter(Boolean).join(' · ');
  const preview = workerActivityPreview(worker);
  const pstack = workerPstackRow(worker, tr);
  return (
    <View style={[styles.row, { backgroundColor: t.card, borderColor: t.border }]}>
      <View style={[styles.dot, { backgroundColor: color }]} />
      <View style={styles.body}>
        <View style={styles.line}>
          <Text variant="subhead" weight="semibold" numberOfLines={1} style={{ flex: 1 }}>
            {worker.title}
          </Text>
          <Text variant="caption" tone="tertiary">
            {when}
          </Text>
        </View>
        <Text variant="footnote" tone="secondary" numberOfLines={1}>
          <Text variant="footnote" weight="medium" style={{ color }}>
            {tr(workerStatusKey(worker.status))}
          </Text>
          {meta ? ` · ${meta}` : ''}
        </Text>
        {preview ? (
          <Text variant="footnote" tone="tertiary" numberOfLines={1}>
            {preview}
          </Text>
        ) : null}
        {pstack ? (
          <Text variant="footnote" tone="tertiary" numberOfLines={1}>
            {pstack.text}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

export function WorkerListContent({
  workers,
  bots,
  now,
}: {
  workers: readonly Worker[];
  bots: Readonly<Record<string, Bot>>;
  now: number;
}) {
  const items = workerListItems(workers, now);
  return (
    <View>
      {items.map((item) =>
        item.kind === 'section' ? (
          <WorkerSectionHeader key={`section:${item.section}`} section={item.section} />
        ) : (
          <WorkerRowView key={item.worker.id} worker={item.worker} bots={bots} now={now} />
        ),
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
    padding: 12,
    marginBottom: 8,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.card,
  },
  dot: { width: 9, height: 9, borderRadius: 5, marginTop: 6 },
  body: { flex: 1, gap: 3 },
  line: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  section: { paddingTop: 12, paddingBottom: 6 },
});
