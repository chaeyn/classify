import { Smile, Users } from 'lucide-react-native';
import { Pressable, StyleSheet, View } from 'react-native';
import { useT, type T } from '../i18n';
import { REACTIONS, reactionKey, type ReactionView } from '../lib/reactions';
import { Text } from './Text';
import { radius, useTheme } from './theme';

function reactionLabel(emoji: string, translate: T): string {
  const key = reactionKey(emoji);
  return key === null ? emoji : translate(key);
}

export function ReactionBar({
  views,
  disabled,
  onToggle,
}: {
  views: readonly ReactionView[];
  disabled?: boolean;
  onToggle?: (emoji: string) => void;
}) {
  const t = useTheme();
  const { t: tr } = useT();
  if (views.length === 0) return null;
  return (
    <View style={styles.bar} accessibilityLabel={tr('chat.message.reactions')}>
      {views.map((view) => {
        const name = reactionLabel(view.emoji, tr);
        const label = view.mine
          ? tr('chat.message.reactionMine', { name, count: view.count })
          : tr('chat.message.reactionOthers', { name, count: view.count });
        const off = disabled || onToggle === undefined;
        return (
          <Pressable
            key={view.emoji}
            onPress={() => onToggle?.(view.emoji)}
            disabled={off}
            hitSlop={6}
            accessibilityRole="button"
            accessibilityState={{ selected: view.mine, disabled: off }}
            accessibilityLabel={label}
            style={[
              styles.chip,
              {
                backgroundColor: view.mine ? t.active : t.elevated,
                borderColor: view.mine ? t.borderStrong : t.border,
              },
            ]}
          >
            <Text style={styles.emoji}>{view.emoji}</Text>
            <Text variant="caption" weight="medium" tone={view.mine ? 'primary' : 'secondary'}>
              {view.count}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

export function ReactionPicker({
  views,
  onPick,
}: {
  views: readonly ReactionView[];
  onPick: (emoji: string) => void;
}) {
  const t = useTheme();
  const { t: tr } = useT();
  return (
    <View style={styles.picker}>
      {REACTIONS.map((reaction) => {
        const mine = views.some((view) => view.emoji === reaction.emoji && view.mine);
        const name = tr(reaction.key);
        return (
          <Pressable
            key={reaction.emoji}
            onPress={() => onPick(reaction.emoji)}
            accessibilityRole="button"
            accessibilityState={{ selected: mine }}
            accessibilityLabel={mine ? tr('chat.message.removeReaction', { name }) : name}
            style={({ pressed }) => [
              styles.option,
              {
                backgroundColor: mine ? t.active : pressed ? t.hover : t.cardInset,
                borderColor: mine ? t.borderStrong : t.border,
              },
            ]}
          >
            <Text style={styles.optionEmoji}>{reaction.emoji}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

export function ReactionFooter({
  views,
  connected,
  align = 'left',
  onToggle,
  onAdd,
  onAskAnotherBot,
}: {
  views: readonly ReactionView[];
  connected: boolean;
  align?: 'left' | 'right';
  onToggle?: (emoji: string) => void;
  onAdd?: () => void;
  onAskAnotherBot?: () => void;
}) {
  const t = useTheme();
  const { t: tr } = useT();
  if (views.length === 0 && (!connected || (!onAdd && !onAskAnotherBot))) return null;
  return (
    <View style={[styles.footer, align === 'right' && styles.footerRight]}>
      {views.length > 0 ? (
        <ReactionBar views={views} disabled={!connected} onToggle={connected ? onToggle : undefined} />
      ) : null}
      {connected && onAdd ? (
        <Pressable
          onPress={onAdd}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel={tr('chat.message.addReaction')}
          style={({ pressed }) => [styles.iconAction, { opacity: pressed ? 0.6 : 1 }]}
        >
          <Smile size={16} color={t.textTertiary} strokeWidth={1.9} />
        </Pressable>
      ) : null}
      {connected && onAskAnotherBot ? (
        <Pressable
          onPress={onAskAnotherBot}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel={tr('chat.teamRoute.letAnswer')}
          style={({ pressed }) => [styles.askAction, { opacity: pressed ? 0.6 : 1 }]}
        >
          <Users size={14} color={t.textTertiary} strokeWidth={1.9} />
          <Text variant="footnote" tone="tertiary">
            {tr('chat.teamRoute.letAnswer')}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  bar: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.pill,
    paddingHorizontal: 8,
    paddingVertical: 3,
    minHeight: 26,
  },
  emoji: { fontSize: 14, lineHeight: 18 },
  picker: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 8, paddingVertical: 8, alignSelf: 'stretch' },
  option: {
    width: 44,
    height: 44,
    borderRadius: 22,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
  optionEmoji: { fontSize: 23, lineHeight: 28 },
  footer: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 8,
    marginTop: 6,
    alignSelf: 'flex-start',
  },
  footerRight: { alignSelf: 'flex-end', justifyContent: 'flex-end' },
  iconAction: {
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  askAction: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingVertical: 2 },
});
