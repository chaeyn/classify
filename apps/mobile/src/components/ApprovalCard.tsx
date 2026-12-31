import { useT } from '../i18n';
import { ChevronRight, Paperclip, Share, ShieldQuestion, SquareTerminal } from 'lucide-react-native';
import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { splitDraftRows, type Approval } from '../protocol';
import { resolveApproval } from '../lib/store';
import { Text } from './Text';
import { radius, useTheme } from './theme';

function useCountdown(expiresAt: string): string {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const left = Math.max(0, Math.floor((Date.parse(expiresAt) - now) / 1000));
  return `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
}

export function ApprovalCard({ approval, botName }: { approval: Approval; botName?: string }) {
  const t = useTheme();
  const { t: tr } = useT();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const countdown = useCountdown(approval.expiresAt);
  const isDraft = approval.kind === 'draft';
  const Icon = approval.kind === 'draft' ? Share : approval.kind === 'run' ? SquareTerminal : ShieldQuestion;

  const decide = async (decision: 'allow-once' | 'deny' | 'send' | 'discard') => {
    setBusy(true);
    setError(null);
    try {
      await resolveApproval(approval.id, decision);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const title =
    approval.kind === 'draft' && approval.preview.form === 'mapped' && approval.preview.to
      ? tr('approval.draftTo', { to: approval.preview.to })
      : approval.summary;

  return (
    <View style={[styles.card, { backgroundColor: t.card, borderColor: t.border }]}>
      <View style={styles.head}>
        <Icon size={18} color={t.textSecondary} strokeWidth={1.75} />
        <Text variant="subhead" weight="medium" style={{ flex: 1 }} numberOfLines={2}>
          {title}
        </Text>
        <Text variant="footnote" tone="tertiary">
          {tr('approval.left', { time: countdown })}
        </Text>
      </View>

      <Text variant="footnote" tone="tertiary" style={{ marginTop: 8 }}>
        {botName ? `${botName} · ` : ''}
        <Text variant="footnote" weight="mono" tone="secondary">
          {approval.kind === 'draft' ? approval.preview.address : approval.tool}
        </Text>
        {approval.kind === 'draft' ? `  ${approval.tool}` : ''}
      </Text>

      {approval.kind === 'draft' && approval.preview.form === 'mapped' ? (
        <>
          <View style={styles.fields}>
            {approval.preview.to ? <Field label={tr('approval.to')} value={approval.preview.to} /> : null}
            {approval.preview.subject ? <Field label={tr('approval.subject')} value={approval.preview.subject} /> : null}
          </View>
          {approval.preview.body ? (
            <View style={[styles.inset, { backgroundColor: t.cardInset }]}>
              <Text variant="subhead" style={{ lineHeight: 22 }}>
                {approval.preview.body}
              </Text>
            </View>
          ) : null}
          {approval.preview.attachments.length > 0 && (
            <View style={styles.chips}>
              {approval.preview.attachments.map((name, index) => (
                <View key={index} style={[styles.chip, { backgroundColor: t.cardInset }]}>
                  <Paperclip size={13} color={t.textSecondary} />
                  <Text variant="footnote" tone="secondary" style={{ flexShrink: 1, minWidth: 0 }}>
                    {name}
                  </Text>
                </View>
              ))}
            </View>
          )}
        </>
      ) : approval.kind === 'draft' && approval.preview.form === 'table' ? (
        <TablePreview preview={approval.preview} tool={approval.tool} />
      ) : approval.kind === 'run' ? (
        <View style={[styles.inset, { backgroundColor: t.cardInset }]}>
          <Text variant="footnote" weight="mono">
            {approval.command}
          </Text>
        </View>
      ) : approval.detail ? (
        <Text variant="subhead" tone="secondary" style={{ marginTop: 10 }} numberOfLines={10}>
          {approval.detail}
        </Text>
      ) : null}

      {error && (
        <Text variant="footnote" tone="danger" style={{ marginTop: 10 }}>
          {error}
        </Text>
      )}

      <View style={styles.actions}>
        <Pressable
          disabled={busy}
          onPress={() => decide(isDraft ? 'discard' : 'deny')}
          style={({ pressed }) => [styles.button, { backgroundColor: pressed ? t.active : t.cardInset }]}
        >
          <Text variant="headline" weight="semibold">
            {isDraft ? tr('approval.discard') : tr('approval.deny')}
          </Text>
        </Pressable>
        <Pressable
          disabled={busy}
          onPress={() => decide(isDraft ? 'send' : 'allow-once')}
          style={({ pressed }) => [styles.button, { backgroundColor: t.primary, opacity: busy ? 0.5 : pressed ? 0.85 : 1 }]}
        >
          <Text variant="headline" weight="semibold" tone="onPrimary">
            {isDraft ? tr('approval.send') : tr('approval.allowOnce')}
          </Text>
        </Pressable>
      </View>
      {isDraft && (
        <Text variant="footnote" tone="tertiary" style={{ marginTop: 10, textAlign: 'center' }}>
          {tr('approval.hint')}
        </Text>
      )}
    </View>
  );
}

type TablePreviewData = Extract<Extract<Approval, { kind: 'draft' }>['preview'], { form: 'table' }>;

function TablePreview({ preview, tool }: { preview: TablePreviewData; tool: string }) {
  const t = useTheme();
  const { t: tr } = useT();
  const [showDetails, setShowDetails] = useState(false);
  const { visible, ids } = splitDraftRows(preview.rows);
  const observed = preview.observed?.trim();
  const recipient = observed || (ids.length > 0 ? tool : null);

  return (
    <>
      {(recipient || visible.length > 0) && (
        <View style={styles.fields}>
          {recipient ? <Field label={tr('approval.recipient')} value={recipient} /> : null}
          {visible.map((row) => (
            <Field key={row.name} label={row.name} value={row.value} />
          ))}
        </View>
      )}
      {ids.length > 0 ? (
        <>
          <Pressable
            onPress={() => setShowDetails((open) => !open)}
            accessibilityRole="button"
            accessibilityState={{ expanded: showDetails }}
            style={styles.detailsToggle}
          >
            <Text variant="footnote" tone="secondary">
              {tr('approval.details')}
            </Text>
            <ChevronRight
              size={14}
              color={t.textSecondary}
              style={{ transform: [{ rotate: showDetails ? '90deg' : '0deg' }] }}
            />
          </Pressable>
          {showDetails ? (
            <View style={[styles.fields, styles.detailsFields]}>
              {ids.map((row) => (
                <Field key={row.name} label={row.name} value={row.value} />
              ))}
            </View>
          ) : null}
        </>
      ) : null}
    </>
  );
}

function Field({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.field}>
      <Text variant="subhead" tone="tertiary" style={styles.fieldLabel}>
        {label}
      </Text>
      <Text variant="subhead" style={{ flex: 1 }}>
        {value}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.card, padding: 16 },
  head: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  fields: { marginTop: 12, gap: 6 },
  detailsFields: { marginTop: 4 },
  detailsToggle: { flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start', minHeight: 32, marginTop: 4 },
  field: { flexDirection: 'row', gap: 8 },
  fieldLabel: { minWidth: 64, maxWidth: '35%', flexShrink: 0 },
  inset: { marginTop: 12, borderRadius: radius.lg, padding: 14 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 12 },
  chip: { maxWidth: '100%', flexDirection: 'row', alignItems: 'center', gap: 6, borderRadius: radius.sm, paddingHorizontal: 10, paddingVertical: 5 },
  actions: { flexDirection: 'row', gap: 10, marginTop: 16 },
  button: { flex: 1, height: 46, borderRadius: radius.pill, alignItems: 'center', justifyContent: 'center' },
});
