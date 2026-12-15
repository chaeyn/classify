import { Check, ChevronRight, type LucideIcon } from 'lucide-react-native';
import { Children, Fragment, type ReactNode } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Switch, View } from 'react-native';
import { Text } from './Text';
import { radius, useTheme } from './theme';

export function Card({ title, footer, children }: { title?: string; footer?: string; children: ReactNode }) {
  const t = useTheme();
  const rows = Children.toArray(children).filter(Boolean);
  return (
    <View style={{ gap: 8 }}>
      {title ? (
        <Text variant="footnote" weight="semibold" tone="tertiary" style={styles.note}>
          {title}
        </Text>
      ) : null}
      {rows.length > 0 && (
        <View style={[styles.card, { backgroundColor: t.elevated }]}>
          {rows.map((row, i) => (
            <Fragment key={i}>
              {i > 0 && <View style={[styles.hairline, { backgroundColor: t.border }]} />}
              {row}
            </Fragment>
          ))}
        </View>
      )}
      {footer ? (
        <Text variant="footnote" tone="tertiary" style={styles.note}>
          {footer}
        </Text>
      ) : null}
    </View>
  );
}

export function Tile({ icon: Icon, tint }: { icon: LucideIcon; tint: string }) {
  return (
    <View style={[styles.tile, { backgroundColor: tint }]}>
      <Icon size={17} color="#fff" strokeWidth={2.2} />
    </View>
  );
}

export function Row({
  icon,
  tint,
  label,
  detail,
  value,
  right,
  mono,
  danger,
  chevron,
  onPress,
  onLongPress,
}: {
  icon?: LucideIcon;
  tint?: string;
  label: string;
  detail?: string | null;
  value?: string | null;
  right?: ReactNode;
  mono?: boolean;
  danger?: boolean;
  chevron?: boolean;
  onPress?: () => void;
  onLongPress?: () => void;
}) {
  const t = useTheme();
  const body = (
    <>
      {icon ? <Tile icon={icon} tint={tint ?? t.textTertiary} /> : null}
      <View style={{ flex: 1, gap: 2 }}>
        <Text variant="callout" weight="medium" tone={danger ? 'danger' : 'primary'} numberOfLines={1}>
          {label}
        </Text>
        {detail ? (
          <Text variant="footnote" tone="tertiary" numberOfLines={2}>
            {detail}
          </Text>
        ) : null}
      </View>
      {value ? (
        <Text variant="callout" tone="tertiary" weight={mono ? 'mono' : 'regular'} numberOfLines={1} selectable={!onPress} style={styles.value}>
          {value}
        </Text>
      ) : null}
      {right}
      {(chevron ?? (!!onPress && !danger)) ? <ChevronRight size={18} color={t.textTertiary} /> : null}
    </>
  );
  if (!onPress && !onLongPress) return <View style={styles.row}>{body}</View>;
  return (
    <Pressable onPress={onPress} onLongPress={onLongPress} style={({ pressed }) => [styles.row, pressed && { backgroundColor: t.elevatedHover }]}>
      {body}
    </Pressable>
  );
}

export function Options<V extends string>({
  value,
  options,
  onChange,
  busy,
}: {
  value: V | null | undefined;
  options: { value: V; label: string; detail?: string }[];
  onChange: (value: V) => void;
  busy?: boolean;
}) {
  const t = useTheme();
  return (
    <>
      {options.map((option) => (
        <Pressable
          key={option.value}
          disabled={busy}
          onPress={() => option.value !== value && onChange(option.value)}
          style={({ pressed }) => [styles.row, pressed && { backgroundColor: t.elevatedHover }]}
        >
          <View style={{ flex: 1, gap: 2 }}>
            <Text variant="callout" weight="medium">
              {option.label}
            </Text>
            {option.detail ? (
              <Text variant="footnote" tone="tertiary">
                {option.detail}
              </Text>
            ) : null}
          </View>
          {option.value === value ? <Check size={20} color={t.accentBlue} strokeWidth={2.4} /> : null}
        </Pressable>
      ))}
    </>
  );
}

export function SwitchRow({ label, detail, value, onChange, disabled }: { label: string; detail?: string; value: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  const t = useTheme();
  return (
    <View style={styles.row}>
      <View style={{ flex: 1, gap: 2 }}>
        <Text variant="callout" weight="medium">
          {label}
        </Text>
        {detail ? (
          <Text variant="footnote" tone="tertiary">
            {detail}
          </Text>
        ) : null}
      </View>
      <Switch value={value} onValueChange={onChange} disabled={disabled} trackColor={{ true: t.success }} />
    </View>
  );
}

export function Meter({ percent }: { percent: number }) {
  const t = useTheme();
  const p = Math.max(0, Math.min(100, percent));
  const color = p >= 100 ? t.danger : p >= 80 ? t.warn : t.accentBlue;
  return (
    <View style={[styles.meter, { backgroundColor: t.active }]}>
      <View style={{ width: `${p}%`, height: '100%', borderRadius: 3, backgroundColor: color }} />
    </View>
  );
}

export function StatusDot({ color }: { color: string }) {
  return <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: color }} />;
}

export function LoadState({ loading, error, empty, onRetry, retryLabel }: { loading: boolean; error: string | null; empty?: string | false; onRetry: () => void; retryLabel: string }) {
  const t = useTheme();
  if (loading) return <ActivityIndicator style={{ marginTop: 32 }} color={t.textTertiary} />;
  if (error)
    return (
      <View style={{ alignItems: 'center', gap: 10, marginTop: 24 }}>
        <Text variant="subhead" tone="danger" style={{ textAlign: 'center' }}>
          {error}
        </Text>
        <Pressable onPress={onRetry} hitSlop={8}>
          <Text variant="subhead" weight="semibold" style={{ color: t.accentBlue }}>
            {retryLabel}
          </Text>
        </Pressable>
      </View>
    );
  if (empty)
    return (
      <Text variant="subhead" tone="tertiary" style={{ textAlign: 'center', marginTop: 24 }}>
        {empty}
      </Text>
    );
  return null;
}

const styles = StyleSheet.create({
  note: { paddingHorizontal: 6 },
  card: { borderRadius: radius.card + 4, overflow: 'hidden' },
  hairline: { height: StyleSheet.hairlineWidth, marginLeft: 16 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 54, paddingHorizontal: 16, paddingVertical: 10 },
  tile: { width: 32, height: 32, borderRadius: 9, alignItems: 'center', justifyContent: 'center', marginLeft: -2 },
  value: { flexShrink: 1, maxWidth: '50%', textAlign: 'right' },
  meter: { height: 6, borderRadius: 3, overflow: 'hidden' },
});
