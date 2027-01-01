import { Pressable, StyleSheet } from 'react-native';
import { Text } from './Text';
import { radius, useTheme } from './theme';

export function Button({
  title,
  onPress,
  kind = 'primary',
  disabled,
  busy,
}: {
  title: string;
  onPress: () => void;
  kind?: 'primary' | 'secondary' | 'danger';
  disabled?: boolean;
  busy?: boolean;
}) {
  const t = useTheme();
  const primary = kind === 'primary';
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled || busy}
      accessibilityState={{ busy }}
      style={({ pressed }) => [
        styles.button,
        { backgroundColor: primary ? t.primary : t.grouped, opacity: disabled ? 0.35 : pressed ? 0.75 : 1 },
      ]}
    >
      <Text variant="headline" weight="semibold" tone={primary ? 'onPrimary' : kind === 'danger' ? 'danger' : 'primary'}>
        {busy ? `${title}…` : title}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: { height: 52, borderRadius: radius.pill, alignItems: 'center', justifyContent: 'center' },
});
