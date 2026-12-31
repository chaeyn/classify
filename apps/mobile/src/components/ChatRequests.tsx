import { ChevronRight, ShieldQuestion } from 'lucide-react-native';
import { useState } from 'react';
import { Keyboard, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useT } from '../i18n';
import { ELICITATION_OUTCOME_KEYS } from '../lib/elicitations';
import type { Approval } from '../protocol';
import { ApprovalCard } from './ApprovalCard';
import { ChatSheet } from './ChatSheet';
import { ElicitationDock, type ElicitationBoard } from './ElicitationDock';
import { Text } from './Text';
import { radius, useTheme } from './theme';

export function ChatRequests({ approvals, board }: {
  approvals: readonly Approval[];
  board: ElicitationBoard;
}) {
  const { t: tr } = useT();
  const t = useTheme();
  const [open, setOpen] = useState(false);
  const pending = board.visible ? board.pending : [];
  const resolved = board.visible ? board.resolved[0] : undefined;
  const title = [
    pending.length ? tr('chat.requests.answers', { count: pending.length }) : null,
    approvals.length ? tr('chat.requests.approvals', { count: approvals.length }) : null,
  ].filter(Boolean).join(' · ') || (resolved && tr(ELICITATION_OUTCOME_KEYS[resolved.outcome]));
  if (!title) return null;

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
        <ShieldQuestion size={19} color={t.textSecondary} />
        <View style={{ flex: 1, gap: 3 }}>
          <Text variant="subhead" weight="semibold">{title}</Text>
          <Text variant="footnote" tone="secondary" numberOfLines={1}>
            {pending[0]?.message || approvals[0]?.summary || resolved?.item.message}
          </Text>
        </View>
        <ChevronRight size={17} color={t.textTertiary} />
      </Pressable>
      <ChatSheet visible={open} title={title} onClose={() => setOpen(false)}>
        <ScrollView
          style={{ flexGrow: 0, flexShrink: 1 }}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={styles.list}
        >
          <ElicitationDock board={board} />
          {approvals.map((item) => (
            <ApprovalCard key={item.id} approval={item} botName={board.bots[item.bot]?.name} />
          ))}
        </ScrollView>
      </ChatSheet>
    </>
  );
}

const styles = StyleSheet.create({
  summary: {
    marginTop: 14, flexDirection: 'row', alignItems: 'center', gap: 10,
    borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.card, padding: 14,
  },
  list: { padding: 12, gap: 12 },
});
