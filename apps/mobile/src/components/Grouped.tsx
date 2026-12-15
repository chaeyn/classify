import { Children, Fragment, type ReactNode } from 'react';
import { StyleSheet, TextInput, View, type TextInputProps } from 'react-native';
import { Text } from './Text';
import { radius, useTheme } from './theme';

export function Group({ header, footer, children }: { header?: string; footer?: string; children: ReactNode }) {
  const t = useTheme();
  const items = Children.toArray(children).filter(Boolean);
  return (
    <View style={{ gap: 6 }}>
      {header ? (
        <Text variant="footnote" tone="tertiary" style={styles.header}>
          {header}
        </Text>
      ) : null}
      <View style={[styles.group, { backgroundColor: t.grouped }]}>
        {items.map((child, i) => (
          <Fragment key={i}>
            {i > 0 && <View style={[styles.hairline, { backgroundColor: t.border }]} />}
            {child}
          </Fragment>
        ))}
      </View>
      {footer ? (
        <Text variant="footnote" tone="tertiary" style={styles.header}>
          {footer}
        </Text>
      ) : null}
    </View>
  );
}

export function ValueRow({ label, value, mono, right }: { label: string; value?: string; mono?: boolean; right?: ReactNode }) {
  return (
    <View style={styles.row}>
      <Text variant="body">{label}</Text>
      {right ?? (
        <Text variant="body" tone="tertiary" weight={mono ? 'mono' : 'regular'} selectable numberOfLines={1} style={styles.value}>
          {value}
        </Text>
      )}
    </View>
  );
}

export function InputRow({ label, ...input }: TextInputProps & { label: string }) {
  const t = useTheme();
  return (
    <View style={styles.row}>
      <Text variant="body" style={{ width: 92 }}>
        {label}
      </Text>
      <TextInput
        placeholderTextColor={t.textQuaternary}
        autoCapitalize="none"
        autoCorrect={false}
        {...input}
        style={[styles.input, { color: t.text }]}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  header: { paddingHorizontal: 16 },
  group: { borderRadius: radius.lg, overflow: 'hidden' },
  hairline: { height: StyleSheet.hairlineWidth, marginLeft: 16 },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 48, paddingHorizontal: 16, gap: 12 },
  value: { flexShrink: 1, textAlign: 'right' },
  input: { flex: 1, fontSize: 17, paddingVertical: 12 },
});
