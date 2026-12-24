import { CircleAlert } from 'lucide-react-native';
import { Pressable, StyleSheet, View } from 'react-native';
import { useT, type T } from '../i18n';
import type { FailedReply } from '../lib/chatExtras';
import type { Attempt } from '../protocol';
import { Text } from './Text';
import { radius, useTheme } from './theme';

function attemptOutcome(attempt: Attempt, tr: T): string {
  if (attempt.outcome === 'answered') return tr('chat.runError.answered');
  if (attempt.outcome === 'skipped') return tr('chat.runError.skipped');
  const error = attempt.error?.trim() ?? '';
  return error === '' ? tr('chat.runError.runFailed') : error;
}

export function FailedReplyRow({
  reply,
  canRetry,
  onRetry,
}: {
  reply: FailedReply;
  canRetry: boolean;
  onRetry: () => void;
}) {
  const t = useTheme();
  const { t: tr } = useT();
  const { attempts } = reply;
  const exhausted = attempts.length > 1 && attempts.every((attempt) => attempt.outcome !== 'answered');
  const title = exhausted
    ? tr('chat.runError.exhausted')
    : reply.model
      ? tr('chat.runError.modelFailed', { model: reply.model })
      : tr('chat.runError.failed');
  const detail = reply.error.trim();
  return (
    <View style={[styles.card, { backgroundColor: t.elevated, borderColor: t.border }]}>
      <View style={styles.head}>
        <CircleAlert size={16} color={t.danger} strokeWidth={2} />
        <Text variant="subhead" weight="semibold" style={{ flex: 1 }}>
          {title}
        </Text>
        {canRetry ? (
          <Pressable
            onPress={onRetry}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel={tr('common.retry')}
            style={({ pressed }) => [styles.retry, pressed && { opacity: 0.6 }]}
          >
            <Text variant="subhead" weight="semibold">
              {tr('common.retry')}
            </Text>
          </Pressable>
        ) : null}
      </View>
      {attempts.length > 0 ? (
        <View style={styles.attempts} accessibilityLabel={tr('chat.runError.modelsTried')}>
          {attempts.map((attempt, index) => (
            <Text key={`${attempt.account}/${attempt.model}/${String(index)}`} variant="footnote" tone="secondary">
              {attempt.accountLabel} · {attempt.model}
              <Text variant="footnote" tone={attempt.outcome === 'failed' ? 'danger' : 'tertiary'}>
                {`  ${attemptOutcome(attempt, tr)}`}
              </Text>
            </Text>
          ))}
        </View>
      ) : detail !== '' ? (
        <Text variant="footnote" tone="secondary">
          {detail}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    marginTop: 14,
    marginBottom: 4,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.card,
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 6,
  },
  head: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  retry: { paddingHorizontal: 4, paddingVertical: 2 },
  attempts: { gap: 3, paddingLeft: 24 },
});
