import * as Haptics from 'expo-haptics';
import { Check } from 'lucide-react-native';
import { useRef, useState } from 'react';
import { Platform, Pressable, StyleSheet, View } from 'react-native';
import { useT } from '../i18n';
import type { Choice, ChoiceOption } from '../protocol';
import { shownOf } from './choiceCardState';
import { Text } from './Text';
import { radius, useTheme } from './theme';

function tap() {
  if (Platform.OS !== 'web') void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
}

export function ChoiceCard({
  card,
  connected,
  onPick,
}: {
  card: Choice;
  connected: boolean;
  onPick: (option: ChoiceOption) => void | Promise<void>;
}) {
  const t = useTheme();
  const { t: tr } = useT();
  const [sent, setSent] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const once = useRef(false);
  const shown = shownOf(card, sent);
  const open = shown.state === 'open';

  const pick = async (option: ChoiceOption) => {
    if (!open || !connected || once.current) return;
    once.current = true;
    tap();
    setSent(option.key);
    setError(null);
    try {
      await onPick(option);
    } catch (e) {
      once.current = false;
      setSent(null);
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <View
      style={[
        styles.card,
        open
          ? { backgroundColor: t.card, borderColor: t.border }
          : { backgroundColor: 'transparent', borderColor: t.border },
      ]}
    >
      <View style={styles.head}>
        <Text variant="subhead" weight="medium" style={styles.question}>
          {card.question}
        </Text>
        {shown.state === 'text' ? (
          <Text variant="footnote" tone="tertiary" style={styles.state}>
            {tr('chat.choice.answeredInChat')}
          </Text>
        ) : null}
      </View>
      <View style={styles.options}>
        {card.options.map((option) => {
          const chosen = shown.state === 'picked' && shown.key === option.key;
          const dim = !open && !chosen;
          const disabled = !open || !connected;
          return (
            <Pressable
              key={option.key}
              disabled={disabled}
              onPress={() => void pick(option)}
              accessibilityRole="button"
              accessibilityLabel={
                option.description
                  ? `${option.key}. ${option.label}. ${option.description}`
                  : `${option.key}. ${option.label}`
              }
              accessibilityState={{ disabled, selected: chosen }}
              style={({ pressed }) => [
                styles.option,
                chosen && { backgroundColor: t.hover },
                pressed && !disabled && { backgroundColor: t.hover },
              ]}
            >
              <View
                style={[
                  styles.key,
                  chosen
                    ? { backgroundColor: t.primary, borderColor: t.primary }
                    : { borderColor: t.borderStrong },
                ]}
              >
                {chosen ? (
                  <Check size={13} color={t.onPrimary} strokeWidth={3} />
                ) : (
                  <Text
                    variant="caption"
                    weight="medium"
                    tone={dim ? 'quaternary' : 'secondary'}
                  >
                    {option.key}
                  </Text>
                )}
              </View>
              <View style={styles.optionText}>
                <Text variant="subhead" tone={dim ? 'quaternary' : 'primary'}>
                  {option.label}
                </Text>
                {option.description ? (
                  <Text variant="footnote" tone="quaternary">
                    {option.description}
                  </Text>
                ) : null}
              </View>
            </Pressable>
          );
        })}
      </View>
      {error && open ? (
        <Text variant="footnote" tone="danger" style={styles.error}>
          {error}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.card,
    padding: 12,
    gap: 8,
  },
  head: { flexDirection: 'row', alignItems: 'baseline', gap: 8 },
  question: { flex: 1, minWidth: 0 },
  state: { flexShrink: 0 },
  options: { gap: 4 },
  option: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    minHeight: 44,
    borderRadius: radius.md,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  key: {
    width: 22,
    height: 22,
    borderRadius: radius.sm,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  optionText: { flex: 1, minWidth: 0, gap: 2 },
  error: { marginTop: 2 },
});
