import { Check } from 'lucide-react-native';
import type { ReactNode } from 'react';
import { ActivityIndicator, Platform, Pressable, StyleSheet, TextInput, View } from 'react-native';
import { BotAvatar } from '../avatar/BotAvatar';
import type { Bot } from '../protocol';
import { Text } from './Text';
import { radius, useTheme } from './theme';

export function Field({
  value,
  onChange,
  placeholder,
  autoFocus,
  onSubmit,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  autoFocus?: boolean;
  onSubmit?: () => void;
}) {
  const t = useTheme();
  return (
    <TextInput
      value={value}
      onChangeText={onChange}
      placeholder={placeholder}
      placeholderTextColor={t.textTertiary}
      autoFocus={autoFocus}
      maxLength={200}
      returnKeyType="done"
      onSubmitEditing={onSubmit}
      style={[styles.field, { color: t.text }]}
    />
  );
}

export function BotRow({
  bot,
  detail,
  selected,
  right,
  disabled,
  onPress,
}: {
  bot: Bot;
  detail?: string | null;
  selected?: boolean;
  right?: ReactNode;
  disabled?: boolean;
  onPress?: () => void;
}) {
  const t = useTheme();
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled || !onPress}
      accessibilityState={selected === undefined ? undefined : { checked: selected }}
      style={({ pressed }) => [styles.row, pressed && { backgroundColor: t.elevatedHover }, disabled && { opacity: 0.45 }]}
    >
      <BotAvatar botId={bot.id} appearance={bot.appearance} size={36} />
      <View style={{ flex: 1, gap: 2 }}>
        <Text variant="callout" weight="medium" numberOfLines={1}>
          {bot.name}
        </Text>
        {detail ? (
          <Text variant="footnote" tone="tertiary" numberOfLines={1}>
            {detail}
          </Text>
        ) : null}
      </View>
      {right}
      {selected !== undefined ? (
        <View style={[styles.check, selected ? { backgroundColor: t.accentBlue, borderColor: t.accentBlue } : { borderColor: t.textTertiary }]}>
          {selected ? <Check size={14} color="#fff" strokeWidth={3} /> : null}
        </View>
      ) : null}
    </Pressable>
  );
}

export function PrimaryButton({ label, onPress, disabled, busy }: { label: string; onPress: () => void; disabled?: boolean; busy?: boolean }) {
  const t = useTheme();
  const off = disabled || busy;
  return (
    <Pressable
      onPress={onPress}
      disabled={off}
      accessibilityRole="button"
      style={({ pressed }) => [styles.button, { backgroundColor: off ? t.active : t.primary }, pressed && { opacity: 0.8 }]}
    >
      {busy ? <ActivityIndicator color={t.textTertiary} /> : null}
      <Text variant="callout" weight="semibold" style={{ color: off ? t.textTertiary : t.onPrimary }}>
        {label}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  field: { height: 50, paddingHorizontal: 16, fontSize: 17, ...(Platform.OS === 'web' ? { outlineStyle: 'none' as never } : null) },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56, paddingHorizontal: 16, paddingVertical: 8 },
  check: { width: 24, height: 24, borderRadius: 12, borderWidth: 2, alignItems: 'center', justifyContent: 'center' },
  button: { flexDirection: 'row', gap: 8, height: 52, borderRadius: radius.pill, alignItems: 'center', justifyContent: 'center' },
});
