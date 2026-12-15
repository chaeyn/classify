import { useT } from '../i18n';
import type { LucideIcon } from 'lucide-react-native';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Animated, Easing, KeyboardAvoidingView, Modal, Platform, Pressable, StyleSheet, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Text } from './Text';
import { radius, useTheme } from './theme';

export type SheetAction = { label: string; icon?: LucideIcon; destructive?: boolean; onPress: () => void };
export type SheetInput = { initial: string; placeholder?: string; submit: string; onSubmit: (value: string) => void };
export type Sheet = { header?: ReactNode; title?: string; message?: string; input?: SheetInput; actions: SheetAction[] };

export function ActionSheet({ sheet, onClose }: { sheet: Sheet | null; onClose: () => void }) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const { t: tr } = useT();
  const [rise] = useState(() => new Animated.Value(0));

  const [shown, setShown] = useState<Sheet | null>(sheet);
  if (sheet && sheet !== shown) setShown(sheet);

  useEffect(() => {
    if (!sheet) return;
    rise.setValue(0);
    Animated.timing(rise, { toValue: 1, duration: 260, easing: Easing.out(Easing.cubic), useNativeDriver: true }).start();
  }, [sheet, rise]);

  const pending = useRef<(() => void) | null>(null);
  const pick = (action: SheetAction) => {
    if (Platform.OS === 'ios') {
      pending.current = action.onPress;
      onClose();
      return;
    }
    onClose();
    action.onPress();
  };
  const runPending = () => {
    const next = pending.current;
    pending.current = null;
    next?.();
  };

  return (
    <Modal visible={!!sheet} transparent animationType="fade" onRequestClose={onClose} onDismiss={runPending} statusBarTranslucent>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1, justifyContent: 'flex-end' }}>
      <Pressable style={[StyleSheet.absoluteFill, { backgroundColor: 'rgba(0,0,0,0.45)' }]} onPress={onClose} accessibilityLabel={tr('common.close')} />
      <Animated.View
        pointerEvents="box-none"
        style={[
          styles.wrap,
          { paddingBottom: Math.max(insets.bottom, 12) },
          { transform: [{ translateY: rise.interpolate({ inputRange: [0, 1], outputRange: [80, 0] }) }] },
        ]}
      >
        {shown && (
          <>
            <View style={[styles.card, { backgroundColor: t.elevated, borderColor: t.border }]}>
              {(shown.header || shown.title || shown.message) && (
                <View style={[styles.head, { borderBottomColor: t.border }]}>
                  {shown.header}
                  {shown.title ? (
                    <Text variant="headline" weight="semibold" style={{ textAlign: 'center' }}>
                      {shown.title}
                    </Text>
                  ) : null}
                  {shown.message ? (
                    <Text variant="footnote" tone="secondary" style={{ textAlign: 'center' }}>
                      {shown.message}
                    </Text>
                  ) : null}
                  {shown.input ? <InputField key={`${shown.title}:${shown.input.initial}`} input={shown.input} onDone={onClose} /> : null}
                </View>
              )}
              {shown.actions.map((action, i) => {
                const color = action.destructive ? t.danger : t.text;
                const Icon = action.icon;
                return (
                  <Pressable
                    key={action.label}
                    onPress={() => pick(action)}
                    style={({ pressed }) => [
                      styles.action,
                      i > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: t.border },
                      pressed && { backgroundColor: t.hover },
                    ]}
                  >
                    <Text variant="callout" weight="medium" style={{ color, flex: 1 }}>
                      {action.label}
                    </Text>
                    {Icon ? <Icon size={20} color={color} strokeWidth={1.9} /> : null}
                  </Pressable>
                );
              })}
            </View>
            <Pressable onPress={onClose} style={({ pressed }) => ({ opacity: pressed ? 0.75 : 1 })}>
              <View style={[styles.cancel, { backgroundColor: t.elevated, borderColor: t.border }]}>
                <Text variant="callout" weight="semibold">
                  {tr('common.cancel')}
                </Text>
              </View>
            </Pressable>
          </>
        )}
      </Animated.View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

function InputField({ input, onDone }: { input: SheetInput; onDone: () => void }) {
  const t = useTheme();
  const [value, setValue] = useState(input.initial);
  const ok = value.trim().length > 0 && value.trim() !== input.initial;
  const submit = () => {
    if (!ok) return;
    onDone();
    input.onSubmit(value.trim());
  };
  return (
    <View style={{ alignSelf: 'stretch', gap: 10, marginTop: 6 }}>
      <TextInput
        value={value}
        onChangeText={setValue}
        placeholder={input.placeholder}
        placeholderTextColor={t.textTertiary}
        autoFocus
        selectTextOnFocus
        returnKeyType="done"
        onSubmitEditing={submit}
        style={[styles.input, { color: t.text, backgroundColor: t.cardInset }]}
      />
      <Pressable onPress={submit} disabled={!ok} style={[styles.submit, { backgroundColor: ok ? t.primary : t.active }]}>
        <Text variant="callout" weight="semibold" style={{ color: ok ? t.onPrimary : t.textTertiary }}>
          {input.submit}
        </Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  input: { height: 46, borderRadius: radius.lg, paddingHorizontal: 14, fontSize: 17 },
  submit: { height: 46, borderRadius: radius.pill, alignItems: 'center', justifyContent: 'center' },

  wrap: { paddingHorizontal: 12, gap: 8 },
  card: { borderRadius: radius.card + 8, overflow: 'hidden', borderWidth: StyleSheet.hairlineWidth },
  head: { alignItems: 'center', gap: 6, paddingHorizontal: 20, paddingTop: 18, paddingBottom: 14, borderBottomWidth: StyleSheet.hairlineWidth },
  action: { flexDirection: 'row', alignItems: 'center', minHeight: 54, paddingHorizontal: 20 },
  cancel: { height: 54, borderRadius: radius.pill, alignItems: 'center', justifyContent: 'center', borderWidth: StyleSheet.hairlineWidth },
});
