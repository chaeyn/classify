import { Check, ShieldQuestion } from 'lucide-react-native';
import { useMemo, useRef, useState } from 'react';
import { Pressable, StyleSheet, Switch, TextInput, View } from 'react-native';
import { useT, type T } from '../i18n';
import {
  ELICITATION_OUTCOME_KEYS,
  elicitationCountdown,
  isElicitationExpired,
  toolDisplayName,
  type ElicitationOutcome,
} from '../lib/elicitations';
import {
  initialElicitationValues,
  parseElicitationSchema,
  validateElicitationValues,
  type ElicitationField,
  type ElicitationFieldError,
  type ElicitationFormValues,
} from '../lib/elicitationSchema';
import { useServerFeature } from '../lib/server';
import { answerElicitation, useClassify } from '../lib/store';
import {
  featureMissingText,
  type Elicitation,
  type ElicitationAction,
} from '../protocol';
import { Text } from './Text';
import { radius, useTheme } from './theme';

const EMPTY_FIELDS: readonly ElicitationField[] = [];
const EMPTY_ERRORS: Readonly<Record<string, ElicitationFieldError>> = {};

function fieldErrorText(tr: T, error: ElicitationFieldError): string {
  switch (error.code) {
    case 'required':
      return tr('elicitations.error.required', { field: error.field });
    case 'number':
      return tr('elicitations.error.number', { field: error.field });
    case 'integer':
      return tr('elicitations.error.integer', { field: error.field });
    case 'minimum':
      return tr('elicitations.error.minimum', { field: error.field, min: error.min });
    case 'maximum':
      return tr('elicitations.error.maximum', { field: error.field, max: error.max });
    case 'minLength':
      return tr('elicitations.error.minLength', { field: error.field, min: error.min });
    case 'maxLength':
      return tr('elicitations.error.maxLength', { field: error.field, max: error.max });
  }
}

function CardMeta({ item }: { readonly item: Elicitation }) {
  const t = useTheme();
  const label = item.label || item.address;
  const showAddress = item.label !== '' && item.address !== item.label;
  return (
    <View style={styles.meta}>
      <Text variant="footnote" tone="tertiary" numberOfLines={2}>
        <Text variant="footnote" weight="medium" tone="secondary">
          {label}
        </Text>
        {showAddress ? <Text variant="footnote" tone="tertiary">{` · ${item.address}`}</Text> : null}
        <Text variant="footnote" tone="tertiary">{' · '}</Text>
        {toolDisplayName(item.tool)}
      </Text>
    </View>
  );
}

function ActionButton({
  label,
  onPress,
  disabled,
  primary,
}: {
  readonly label: string;
  readonly onPress?: () => void;
  readonly disabled: boolean;
  readonly primary?: boolean;
}) {
  const t = useTheme();
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      style={({ pressed }) => [
        styles.button,
        {
          backgroundColor: primary ? t.primary : t.cardInset,
          opacity: disabled ? 0.4 : pressed ? 0.8 : 1,
        },
      ]}
    >
      <Text variant="headline" weight="semibold" tone={primary ? 'onPrimary' : 'primary'}>
        {label}
      </Text>
    </Pressable>
  );
}

export function ElicitationCard({
  item,
  now,
  botName,
  onLocalOutcome,
}: {
  readonly item: Elicitation;
  readonly now: number;
  readonly botName?: string;
  readonly onLocalOutcome: (item: Elicitation, outcome: ElicitationOutcome) => void;
}) {
  const t = useTheme();
  const { t: tr } = useT();
  const connected = useClassify((s) => s.connection?.kind === 'connected');
  const answerFeature = useServerFeature('elicitation.answer');
  const form = useMemo(() => parseElicitationSchema(item.requestedSchema), [item.requestedSchema]);
  const fields = form.ok ? form.fields : EMPTY_FIELDS;
  const [values, setValues] = useState<ElicitationFormValues>(() => initialElicitationValues(fields));
  const [attempted, setAttempted] = useState(false);
  const [sending, setSending] = useState<ElicitationAction | null>(null);
  const [error, setError] = useState<string | null>(null);
  const sendingRef = useRef(false);
  const expired = isElicitationExpired(item, now);
  const canAnswer = connected && answerFeature === 'ready';
  const disabled = sending !== null || expired || !canAnswer;
  const validation = form.ok ? validateElicitationValues(fields, values) : null;
  const errors: Readonly<Record<string, ElicitationFieldError>> =
    attempted && validation !== null ? validation.errors : EMPTY_ERRORS;
  const clock = elicitationCountdown(item.expiresAt, now);

  const change = (key: string, next: string | boolean) => {
    setValues((current) => ({ ...current, [key]: next }));
  };

  const submit = async (action: ElicitationAction, content?: Record<string, unknown>) => {
    if (sendingRef.current) return;
    sendingRef.current = true;
    setSending(action);
    setError(null);
    try {
      const result = await answerElicitation(item.id, action, content);
      if (result.ok || result.reason === 'busy') return;
      if (result.reason === 'already-answered') {
        onLocalOutcome(item, 'already-answered');
        return;
      }
      if (result.reason === 'unsupported') {
        setError(featureMissingText({ side: 'server', feature: 'elicitation.answer' }));
        return;
      }
      if (result.reason === 'invalid_params') {
        setError(result.message ?? tr('elicitations.failure.invalid'));
        return;
      }
      setError([tr('elicitations.failure.failed'), result.message].filter(Boolean).join(' '));
    } finally {
      sendingRef.current = false;
      setSending(null);
    }
  };

  const accept = () => {
    if (validation === null) return;
    setAttempted(true);
    if (Object.keys(validation.errors).length > 0) return;
    void submit('accept', validation.content);
  };

  let status: string | null = null;
  if (sending !== null) status = tr('elicitations.sending');
  else if (!connected) status = tr('elicitations.offline');
  else if (answerFeature === 'missing') {
    status = featureMissingText({ side: 'server', feature: 'elicitation.answer' });
  }

  return (
    <View
      style={[styles.card, { backgroundColor: t.card, borderColor: t.border }]}
      accessibilityLabel={tr('elicitations.title')}
    >
      <View style={styles.head}>
        <ShieldQuestion size={18} color={t.textSecondary} strokeWidth={1.75} />
        <Text variant="subhead" weight="medium" style={{ flex: 1 }} numberOfLines={2}>
          {botName ? tr('elicitations.botWaiting', { name: botName }) : tr('elicitations.waiting')}
        </Text>
        <Text variant="footnote" tone="tertiary">
          {clock === null ? tr('elicitations.expired') : tr('elicitations.expiresIn', { clock })}
        </Text>
      </View>
      <CardMeta item={item} />
      <Text variant="subhead" style={styles.message}>
        {item.message}
      </Text>
      <View style={styles.fields} accessibilityLabel={tr('elicitations.form')}>
        {form.ok ? (
          fields.map((field, index) => (
            <FieldRow
              key={field.key}
              index={index}
              field={field}
              value={values[field.key]}
              error={errors[field.key]}
              disabled={disabled}
              onChange={(next) => change(field.key, next)}
            />
          ))
        ) : (
          <Text variant="footnote" tone="danger" accessibilityLiveRegion="polite">
            {tr('elicitations.unsupportedForm')}
          </Text>
        )}
        {status !== null ? (
          <Text variant="footnote" tone="tertiary" accessibilityLiveRegion="polite">
            {status}
          </Text>
        ) : null}
        <View style={styles.actions}>
          <ActionButton
            label={tr('elicitations.decline')}
            disabled={disabled}
            onPress={() => void submit('decline')}
          />
          <ActionButton
            label={tr('elicitations.cancel')}
            disabled={disabled}
            onPress={() => void submit('cancel')}
          />
          <ActionButton
            label={tr('elicitations.accept')}
            disabled={disabled || !form.ok}
            primary
            onPress={accept}
          />
        </View>
        {error !== null ? (
          <Text variant="footnote" tone="danger" accessibilityLiveRegion="polite">
            {error}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

function FieldRow({
  index,
  field,
  value,
  error,
  disabled,
  onChange,
}: {
  readonly index: number;
  readonly field: ElicitationField;
  readonly value: string | boolean | undefined;
  readonly error: ElicitationFieldError | undefined;
  readonly disabled: boolean;
  readonly onChange: (next: string | boolean) => void;
}) {
  const t = useTheme();
  const { t: tr } = useT();
  const label = field.title ?? field.key;
  const required = field.required ? (
    <Text variant="caption" tone="tertiary">
      {tr('elicitations.required')}
    </Text>
  ) : null;
  const errorNode = error !== undefined ? (
    <Text variant="footnote" tone="danger" accessibilityLiveRegion="polite">
      {fieldErrorText(tr, error)}
    </Text>
  ) : null;
  const description = field.description !== null ? (
    <Text variant="footnote" tone="tertiary">
      {field.description}
    </Text>
  ) : null;

  if (field.kind === 'boolean') {
    return (
      <View style={styles.field}>
        <View style={styles.booleanRow}>
          <View style={styles.fieldText}>
            <View style={styles.labelRow}>
              <Text variant="subhead" weight="medium">
                {label}
              </Text>
              {required}
            </View>
            {description}
          </View>
          <Switch
            value={value === true}
            onValueChange={(next) => onChange(next)}
            disabled={disabled}
            trackColor={{ true: t.success }}
            accessibilityLabel={label}
          />
        </View>
        {errorNode}
      </View>
    );
  }

  if (field.kind === 'select') {
    return (
      <View style={styles.field}>
        <View style={styles.labelRow}>
          <Text variant="subhead" weight="medium">
            {label}
          </Text>
          {required}
        </View>
        {description}
        <View style={styles.options}>
          {field.options.map((option, optionIndex) => {
            const selected = value === String(optionIndex);
            return (
              <Pressable
                key={`${index}-${optionIndex}`}
                onPress={() => onChange(String(optionIndex))}
                disabled={disabled}
                accessibilityRole="radio"
                accessibilityState={{ selected, disabled }}
                style={({ pressed }) => [
                  styles.option,
                  {
                    backgroundColor: selected ? t.active : t.cardInset,
                    borderColor: selected ? t.borderStrong : t.border,
                    opacity: disabled ? 0.5 : pressed ? 0.75 : 1,
                  },
                ]}
              >
                <Text variant="subhead">{option.label}</Text>
                {selected ? <Check size={16} color={t.accentBlue} strokeWidth={2.4} /> : null}
              </Pressable>
            );
          })}
        </View>
        {errorNode}
      </View>
    );
  }

  return (
    <View style={styles.field}>
      <View style={styles.labelRow}>
        <Text variant="subhead" weight="medium">
          {label}
        </Text>
        {required}
      </View>
      {description}
      <TextInput
        value={typeof value === 'string' ? value : ''}
        onChangeText={(next) => onChange(next)}
        editable={!disabled}
        keyboardType={
          field.kind === 'number' ? (field.integer ? 'number-pad' : 'decimal-pad') : 'default'
        }
        autoCapitalize="none"
        autoCorrect={false}
        accessibilityLabel={label}
        style={[
          styles.input,
          {
            backgroundColor: t.cardInset,
            borderColor: error !== undefined ? t.danger : t.border,
            color: t.text,
            opacity: disabled ? 0.5 : 1,
          },
        ]}
      />
      {errorNode}
    </View>
  );
}

export function ElicitationResolvedCard({
  item,
  outcome,
  botName,
}: {
  readonly item: Elicitation;
  readonly outcome: ElicitationOutcome;
  readonly botName?: string;
}) {
  const t = useTheme();
  const { t: tr } = useT();
  return (
    <View
      style={[styles.card, { backgroundColor: t.card, borderColor: t.border }]}
      accessibilityLabel={tr('elicitations.title')}
    >
      <View style={styles.head}>
        <ShieldQuestion size={18} color={t.textSecondary} strokeWidth={1.75} />
        <Text variant="subhead" weight="medium" style={{ flex: 1 }} numberOfLines={2}>
          {botName
            ? tr('elicitations.requestedBy', { name: botName })
            : tr('elicitations.title')}
        </Text>
        <Text variant="footnote" tone="tertiary" accessibilityLiveRegion="polite">
          {tr(ELICITATION_OUTCOME_KEYS[outcome])}
        </Text>
      </View>
      <CardMeta item={item} />
      <Text variant="subhead" tone="secondary" style={styles.message}>
        {item.message}
      </Text>
      <View style={styles.actions}>
        <ActionButton label={tr('elicitations.decline')} disabled />
        <ActionButton label={tr('elicitations.cancel')} disabled />
        <ActionButton label={tr('elicitations.accept')} disabled primary />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.card,
    padding: 16,
  },
  head: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  meta: { marginTop: 8 },
  message: { marginTop: 10, lineHeight: 21 },
  fields: { marginTop: 14, gap: 12 },
  field: { gap: 6 },
  fieldText: { flex: 1, gap: 4 },
  labelRow: { flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' },
  booleanRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  options: { gap: 6 },
  option: {
    minHeight: 42,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.md,
    paddingHorizontal: 12,
    paddingVertical: 9,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  input: {
    minHeight: 44,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.md,
    paddingHorizontal: 12,
    paddingVertical: 9,
    fontSize: 16,
  },
  actions: { flexDirection: 'row', gap: 8, marginTop: 4 },
  button: {
    flex: 1,
    height: 42,
    borderRadius: radius.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
