import { Activity, ChevronRight } from 'lucide-react-native';
import { useMemo, useState } from 'react';
import { Keyboard, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useT } from '../i18n';
import { useClassify } from '../lib/store';
import { isLiveWorker, workerListSupported, workersForChat } from '../lib/workers';
import type { Bot, Conversation } from '../protocol';
import { ChatSheet } from './ChatSheet';
import { Text } from './Text';
import { WorkerListContent, useWorkerNow } from './WorkerList';
import { radius, useTheme } from './theme';

export function ChatWorkers({
  conversation,
  bots,
}: {
  conversation: Conversation;
  bots: Readonly<Record<string, Bot>>;
}) {
  const t = useTheme();
  const { t: tr } = useT();
  const stored = useClassify((s) => s.workers);
  const supported = useClassify((s) => workerListSupported(s.features));
  const notice = useClassify((s) => s.workerNotice);
  const [open, setOpen] = useState(false);
  const all = useMemo(() => Object.values(stored), [stored]);
  const hasLive = useMemo(() => all.some(isLiveWorker), [all]);
  const now = useWorkerNow(hasLive);
  const list = useMemo(() => workersForChat(all, conversation, now), [all, conversation, now]);
  const activeCount = list.filter(isLiveWorker).length;
  const finishedCount = list.length - activeCount;
  if (supported !== true || notice !== null || list.length === 0) return null;
  const counts = [
    activeCount > 0 ? tr('worker.activeCount', { count: activeCount }) : null,
    finishedCount > 0 ? tr('worker.finishedCount', { count: finishedCount }) : null,
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        onPress={() => {
          Keyboard.dismiss();
          setOpen(true);
        }}
        style={({ pressed }) => [
          styles.summary,
          { backgroundColor: pressed ? t.active : t.card, borderColor: t.border },
        ]}
      >
        <Activity size={19} color={t.textSecondary} />
        <View style={{ flex: 1, gap: 3 }}>
          <Text variant="subhead" weight="semibold">
            {tr('worker.title')}
          </Text>
          <Text variant="footnote" tone="secondary" numberOfLines={1}>
            {counts}
          </Text>
        </View>
        <ChevronRight size={17} color={t.textTertiary} />
      </Pressable>
      <ChatSheet visible={open} title={tr('worker.title')} hint={counts} onClose={() => setOpen(false)}>
        <ScrollView
          style={{ flexGrow: 0, flexShrink: 1 }}
          contentContainerStyle={styles.sheet}
        >
          <WorkerListContent workers={list} bots={bots} now={now} />
        </ScrollView>
      </ChatSheet>
    </>
  );
}

const styles = StyleSheet.create({
  summary: {
    marginTop: 14,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.card,
    padding: 14,
  },
  sheet: { padding: 12 },
});
