import { ChevronDown, ChevronUp, Pencil, Send, X } from 'lucide-react-native';
import { useState } from 'react';
import { KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useT } from '../i18n';
import { queueCounts, type QueueAction } from '../lib/chatExtras';
import type { QueuedItem } from '../protocol';
import { Text } from './Text';
import { radius, useTheme } from './theme';

export function MessageQueueSheet({
  visible,
  items,
  names,
  error,
  onClose,
  onAction,
}: {
  visible: boolean;
  items: readonly QueuedItem[];
  names?: Readonly<Record<string, string>>;
  error?: string | null;
  onClose: () => void;
  onAction: (action: QueueAction) => void | Promise<void>;
}) {
  const t = useTheme();
  const { t: tr } = useT();
  const insets = useSafeAreaInsets();
  const [editing, setEditing] = useState<{ turn: string; draft: string } | null>(null);
  const active = editing && items.some((item) => item.turn === editing.turn) ? editing : null;

  const close = () => {
    setEditing(null);
    onClose();
  };

  const counts = queueCounts(items);
  const title =
    counts.own > 0
      ? tr('composer.queue.count', { count: counts.own })
      : tr('composer.queue.waitingCount', { count: items.length });
  const hint = counts.own > 0 ? tr('composer.queue.hint') : tr('composer.queue.waitingHint');

  const run = (action: QueueAction) => {
    setEditing(null);
    void Promise.resolve(onAction(action)).catch(() => {});
  };

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onShow={() => setEditing(null)}
      onRequestClose={close}
      statusBarTranslucent
    >
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1, justifyContent: 'flex-end' }}>
        <Pressable style={[StyleSheet.absoluteFill, { backgroundColor: 'rgba(0,0,0,0.45)' }]} onPress={close} accessibilityLabel={tr('common.close')} />
        <View style={[styles.wrap, { paddingBottom: Math.max(insets.bottom, 12) }]}>
          <View style={[styles.card, { backgroundColor: t.elevated, borderColor: t.border }]}>
            <View style={[styles.head, { borderBottomColor: t.border }]}>
              <View style={{ flex: 1, gap: 2 }}>
                <Text variant="headline" weight="semibold">
                  {tr('composer.queue.label')}
                </Text>
                <Text variant="footnote" tone="secondary">
                  {title} · {hint}
                </Text>
              </View>
              <Pressable onPress={close} hitSlop={10} accessibilityRole="button" accessibilityLabel={tr('common.close')} style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}>
                <X size={20} color={t.textSecondary} />
              </Pressable>
            </View>
            {error ? (
              <Text variant="footnote" tone="danger" style={styles.error}>
                {error}
              </Text>
            ) : null}
            <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.list} style={{ flexGrow: 0, maxHeight: 440 }}>
              {items.map((item, index) => {
                const waiting = item.waitingFor;
                const waitingName = waiting ? (names?.[waiting] ?? waiting) : null;
                const isEditing = active?.turn === item.turn;
                const draft = active?.draft ?? item.text;
                const canSave = draft.trim().length > 0 && draft.trim() !== item.text;
                return (
                  <View
                    key={item.turn}
                    accessibilityLabel={tr('composer.queue.item', { index: index + 1, total: items.length })}
                    style={[styles.item, { backgroundColor: t.card, borderColor: t.border }]}
                  >
                    {waitingName ? (
                      <Text variant="footnote" tone="secondary">
                        {tr('composer.queue.waitingFor', { name: waitingName })}
                      </Text>
                    ) : null}
                    {isEditing ? (
                      <>
                        <TextInput
                          value={draft}
                          onChangeText={(next) => setEditing({ turn: item.turn, draft: next })}
                          multiline
                          autoFocus
                          style={[styles.input, { color: t.text, backgroundColor: t.cardInset, borderColor: t.border }]}
                        />
                        <View style={styles.editRow}>
                          <Pressable
                            onPress={() => setEditing(null)}
                            accessibilityRole="button"
                            accessibilityLabel={tr('common.cancel')}
                            style={({ pressed }) => [styles.pill, { backgroundColor: t.grouped }, pressed && { opacity: 0.7 }]}
                          >
                            <Text variant="footnote" weight="semibold">
                              {tr('common.cancel')}
                            </Text>
                          </Pressable>
                          <Pressable
                            onPress={() => {
                              if (!canSave) return;
                              run({ kind: 'edit', turn: item.turn, text: draft.trim() });
                            }}
                            disabled={!canSave}
                            accessibilityRole="button"
                            accessibilityLabel={tr('common.save')}
                            style={({ pressed }) => [
                              styles.pill,
                              { backgroundColor: canSave ? t.primary : t.active },
                              pressed && canSave && { opacity: 0.8 },
                            ]}
                          >
                            <Text variant="footnote" weight="semibold" style={{ color: canSave ? t.onPrimary : t.textTertiary }}>
                              {tr('common.save')}
                            </Text>
                          </Pressable>
                        </View>
                      </>
                    ) : (
                      <>
                        <Text variant="subhead">{item.text}</Text>
                        <View style={styles.actions}>
                          <Pressable
                            onPress={() => run({ kind: 'move', turn: item.turn, index: index - 1 })}
                            disabled={index === 0}
                            hitSlop={6}
                            accessibilityRole="button"
                            accessibilityLabel={tr('composer.queue.moveUp')}
                            accessibilityState={{ disabled: index === 0 }}
                            style={[styles.iconButton, { backgroundColor: t.grouped }]}
                          >
                            <ChevronUp size={16} color={index === 0 ? t.textQuaternary : t.textSecondary} strokeWidth={2.2} />
                          </Pressable>
                          <Pressable
                            onPress={() => run({ kind: 'move', turn: item.turn, index: index + 1 })}
                            disabled={index >= items.length - 1}
                            hitSlop={6}
                            accessibilityRole="button"
                            accessibilityLabel={tr('composer.queue.moveDown')}
                            accessibilityState={{ disabled: index >= items.length - 1 }}
                            style={[styles.iconButton, { backgroundColor: t.grouped }]}
                          >
                            <ChevronDown size={16} color={index >= items.length - 1 ? t.textQuaternary : t.textSecondary} strokeWidth={2.2} />
                          </Pressable>
                          <Pressable
                            onPress={() => run({ kind: 'send-now', turn: item.turn })}
                            accessibilityRole="button"
                            accessibilityLabel={tr('composer.queue.sendNow')}
                            style={({ pressed }) => [styles.sendNow, { backgroundColor: t.grouped }, pressed && { opacity: 0.7 }]}
                          >
                            <Send size={13} color={t.text} strokeWidth={2} />
                            <Text variant="footnote" weight="semibold">
                              {tr('composer.queue.sendNow')}
                            </Text>
                          </Pressable>
                          <View style={{ flex: 1 }} />
                          {waitingName === null ? (
                            <Pressable
                              onPress={() => setEditing({ turn: item.turn, draft: item.text })}
                              hitSlop={6}
                              accessibilityRole="button"
                              accessibilityLabel={tr('composer.queue.edit', { index: index + 1 })}
                              style={[styles.iconButton, { backgroundColor: t.grouped }]}
                            >
                              <Pencil size={15} color={t.textSecondary} strokeWidth={2} />
                            </Pressable>
                          ) : null}
                          <Pressable
                            onPress={() => run({ kind: 'remove', turn: item.turn })}
                            hitSlop={6}
                            accessibilityRole="button"
                            accessibilityLabel={waitingName ? tr('composer.queue.cancelFor', { name: waitingName }) : tr('composer.queue.remove')}
                            style={[styles.iconButton, { backgroundColor: t.grouped }]}
                          >
                            <X size={16} color={t.danger} strokeWidth={2.2} />
                          </Pressable>
                        </View>
                      </>
                    )}
                  </View>
                );
              })}
            </ScrollView>
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  wrap: { paddingHorizontal: 12 },
  card: { borderRadius: radius.card + 8, borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden' },
  head: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  error: { paddingHorizontal: 16, paddingTop: 10 },
  list: { padding: 12, gap: 8 },
  item: { borderRadius: radius.lg, borderWidth: StyleSheet.hairlineWidth, padding: 12, gap: 8 },
  actions: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  iconButton: { width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
  sendNow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    height: 32,
    borderRadius: radius.pill,
    paddingHorizontal: 11,
  },
  pill: { height: 34, borderRadius: radius.pill, paddingHorizontal: 14, alignItems: 'center', justifyContent: 'center' },
  editRow: { flexDirection: 'row', justifyContent: 'flex-end', gap: 8 },
  input: {
    minHeight: 40,
    maxHeight: 140,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 10,
    paddingVertical: 8,
    fontSize: 16,
    lineHeight: 21,
  },
});
