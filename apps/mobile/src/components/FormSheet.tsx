import { Check } from 'lucide-react-native';
import { useEffect, useState } from 'react';
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
  type KeyboardTypeOptions,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useT } from '../i18n';
import { Button } from './Button';
import { Text } from './Text';
import { radius, useTheme } from './theme';

export type FormChoiceOption = { readonly value: string; readonly label: string; readonly detail?: string };

export type FormField =
  | {
      readonly kind: 'text';
      readonly key: string;
      readonly label: string;
      readonly initial?: string;
      readonly placeholder?: string;
      readonly hint?: string;
      readonly multiline?: boolean;
      readonly keyboardType?: KeyboardTypeOptions;
      readonly autoCapitalize?: 'none' | 'sentences' | 'words' | 'characters';
    }
  | {
      readonly kind: 'secret';
      readonly key: string;
      readonly label: string;
      readonly placeholder?: string;
      readonly hint?: string;
    }
  | {
      readonly kind: 'choice';
      readonly key: string;
      readonly label: string;
      readonly initial: string;
      readonly options: readonly FormChoiceOption[];
    };

export type FormConfig = {
  readonly title: string;
  readonly message?: string;
  readonly fields: readonly FormField[];
  readonly submitLabel: string;
  readonly cancelLabel?: string;
  readonly onSubmit: (values: Readonly<Record<string, string>>) => Promise<string | null>;
};

function initialValues(fields: readonly FormField[]): Record<string, string> {
  const values: Record<string, string> = {};
  for (const field of fields) {
    values[field.key] = field.kind === 'choice' || field.kind === 'text' ? (field.initial ?? '') : '';
  }
  return values;
}

export function FormSheet({ form, onClose }: { form: FormConfig | null; onClose: () => void }) {
  return (
    <Modal visible={!!form} transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      {form ? <FormBody form={form} onClose={onClose} /> : null}
    </Modal>
  );
}

function FormBody({ form, onClose }: { form: FormConfig; onClose: () => void }) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const { t: tr } = useT();
  const [values, setValues] = useState<Record<string, string>>(() => initialValues(form.fields));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setValues(initialValues(form.fields));
    setBusy(false);
    setError(null);
  }, [form]);

  const setValue = (key: string, value: string) => {
    setValues((current) => ({ ...current, [key]: value }));
    setError(null);
  };

  const submit = async () => {
    if (busy) return;
    const submitted = values;
    const cleared = { ...submitted };
    for (const field of form.fields) if (field.kind === 'secret') cleared[field.key] = '';
    setValues(cleared);
    setBusy(true);
    setError(null);
    try {
      const result = await form.onSubmit(submitted);
      if (result === null) onClose();
      else setError(result);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setBusy(false);
    }
  };

  const close = () => {
    if (busy) return;
    setValues(initialValues(form.fields));
    onClose();
  };

  return (
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.keyboard}>
      <Pressable style={[StyleSheet.absoluteFill, styles.scrim]} onPress={close} accessibilityLabel={tr('common.close')} />
      <View style={[styles.card, { backgroundColor: t.elevated, borderColor: t.border, paddingBottom: Math.max(insets.bottom, 16) }]}>
        <Text variant="headline" weight="semibold" style={{ textAlign: 'center' }}>
          {form.title}
        </Text>
        {form.message ? (
          <Text variant="footnote" tone="secondary" style={{ textAlign: 'center' }}>
            {form.message}
          </Text>
        ) : null}
        <ScrollView contentContainerStyle={styles.fields} keyboardShouldPersistTaps="handled">
          {form.fields.map((field) => (
            <View key={field.key} style={{ gap: 6 }}>
              <Text variant="footnote" weight="semibold" tone="tertiary">
                {field.label}
              </Text>
              {field.kind === 'choice' ? (
                <View style={[styles.choiceGroup, { borderColor: t.border }]}>
                  {field.options.map((option, index) => {
                    const selected = values[field.key] === option.value;
                    return (
                      <Pressable
                        key={option.value}
                        onPress={() => setValue(field.key, option.value)}
                        style={({ pressed }) => [
                          styles.choiceRow,
                          index > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: t.border },
                          pressed && { backgroundColor: t.hover },
                        ]}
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
                        {selected ? <Check size={20} color={t.accentBlue} strokeWidth={2.4} /> : null}
                      </Pressable>
                    );
                  })}
                </View>
              ) : (
                <TextInput
                  value={values[field.key] ?? ''}
                  onChangeText={(value) => setValue(field.key, value)}
                  placeholder={field.placeholder}
                  placeholderTextColor={t.textTertiary}
                  secureTextEntry={field.kind === 'secret'}
                  multiline={field.kind === 'text' && field.multiline === true}
                  keyboardType={field.kind === 'text' ? field.keyboardType : undefined}
                  autoCapitalize={field.kind === 'text' ? (field.autoCapitalize ?? 'none') : 'none'}
                  autoCorrect={false}
                  editable={!busy}
                  style={[
                    styles.input,
                    field.kind === 'text' && field.multiline === true && styles.multiline,
                    { color: t.text, backgroundColor: t.cardInset },
                  ]}
                />
              )}
              {field.kind !== 'choice' && field.hint ? (
                <Text variant="footnote" tone="tertiary">
                  {field.hint}
                </Text>
              ) : null}
            </View>
          ))}
        </ScrollView>
        {error ? (
          <Text variant="footnote" tone="danger" style={{ textAlign: 'center' }}>
            {error}
          </Text>
        ) : null}
        <View style={styles.actions}>
          <Button title={form.submitLabel} onPress={() => void submit()} busy={busy} />
          <Pressable onPress={close} disabled={busy} style={({ pressed }) => [styles.cancel, pressed && { opacity: 0.7 }]}>
            <Text variant="callout" weight="semibold">
              {form.cancelLabel ?? tr('common.cancel')}
            </Text>
          </Pressable>
        </View>
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  keyboard: { flex: 1, justifyContent: 'flex-end' },
  scrim: { backgroundColor: 'rgba(0,0,0,0.45)' },
  card: {
    marginHorizontal: 12,
    borderRadius: radius.card + 8,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 18,
    paddingTop: 20,
    gap: 12,
    maxHeight: '88%',
  },
  fields: { gap: 14, paddingVertical: 4 },
  input: { minHeight: 46, borderRadius: radius.lg, paddingHorizontal: 14, paddingVertical: 10, fontSize: 17 },
  multiline: { minHeight: 96, textAlignVertical: 'top' },
  choiceGroup: { borderRadius: radius.lg, borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden' },
  choiceRow: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 50, paddingHorizontal: 14, paddingVertical: 8 },
  actions: { gap: 8 },
  cancel: { height: 46, alignItems: 'center', justifyContent: 'center' },
});
