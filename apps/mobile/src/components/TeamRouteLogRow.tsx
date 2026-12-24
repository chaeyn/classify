import { useT, type MessageKey } from '../i18n';
import type {
  Bot,
  TeamPostRole,
  TeamRouteAttemptOutcome,
  TeamRouteBackend,
  TeamRouteLogCorrection,
  TeamRouteLogRow as RouteLogRow,
} from '../protocol';
import { stamp } from '../lib/time';
import { Text } from './Text';
import { radius, useTheme } from './theme';
import { StyleSheet, View } from 'react-native';

function backendKey(backend: TeamRouteBackend): MessageKey {
  switch (backend) {
    case 'jev':
      return 'teamLog.backend.jev';
    case 'leader':
      return 'teamLog.backend.leader';
    case 'rules':
      return 'teamLog.backend.rules';
  }
}

function roleKey(role: TeamPostRole): MessageKey {
  switch (role) {
    case 'answer':
      return 'teamLog.role.answer';
    case 'work':
      return 'teamLog.role.work';
    case 'read':
      return 'teamLog.role.read';
  }
}

function outcomeKey(outcome: TeamRouteAttemptOutcome): MessageKey {
  switch (outcome) {
    case 'used':
      return 'teamLog.outcome.used';
    case 'unsure':
      return 'teamLog.outcome.unsure';
    case 'failed':
      return 'teamLog.outcome.failed';
    case 'timed out':
      return 'teamLog.outcome.timedOut';
  }
}

function sourceKey(source: TeamRouteLogCorrection['source']): MessageKey {
  switch (source) {
    case 'handoff':
      return 'teamLog.source.handoff';
    case 'reroute':
      return 'teamLog.source.reroute';
    case 're-mention':
      return 'teamLog.source.reMention';
    default:
      return 'teamLog.source.unknown';
  }
}

export function TeamRouteLogRow({ row, bots }: { row: RouteLogRow; bots: Readonly<Record<string, Bot>> }) {
  const t = useTheme();
  const { t: tr } = useT();
  const nameOf = (id: string) => bots[id]?.name ?? id;
  return (
    <View style={[styles.card, { backgroundColor: t.elevated }]}>
      <Text variant="subhead" weight="medium" numberOfLines={3}>
        {row.context.post}
      </Text>
      <View style={styles.meta}>
        <Text variant="footnote" tone="tertiary">
          {stamp(row.createdAt)}
        </Text>
        <Text variant="footnote" tone="secondary">
          {tr(backendKey(row.backend))}
        </Text>
      </View>
      <View style={styles.roles}>
        {row.roles.map((item) => (
          <View
            key={`${item.bot}-${item.role}`}
            style={[styles.chip, { backgroundColor: t.cardInset }]}
          >
            <Text variant="caption" weight="medium">
              {nameOf(item.bot)}
            </Text>
            <Text variant="caption" tone="tertiary">
              {tr(roleKey(item.role))}
            </Text>
          </View>
        ))}
      </View>
      {row.attempts.length > 0 ? (
        <View style={styles.section}>
          {row.attempts.map((attempt, index) => (
            <View key={`${attempt.at}-${index}`} style={{ gap: 1 }}>
              <Text variant="footnote" tone="secondary">
                {tr('teamLog.attempt', {
                  backend: tr(backendKey(attempt.backend)),
                  outcome: tr(outcomeKey(attempt.outcome)),
                  ms: attempt.latencyMs,
                })}
              </Text>
              {attempt.model ? (
                <Text variant="caption" tone="tertiary" weight="mono">
                  {attempt.model}
                </Text>
              ) : null}
            </View>
          ))}
        </View>
      ) : null}
      {row.corrections.length > 0 ? (
        <View style={styles.section}>
          <Text variant="footnote" weight="semibold" tone="tertiary">
            {tr('teamLog.corrections')}
          </Text>
          {row.corrections.map((correction, index) => (
            <Text key={`${correction.at}-${index}`} variant="footnote" tone="secondary">
              {tr('teamLog.correction', {
                source: tr(sourceKey(correction.source)),
                bot: nameOf(correction.bot),
              })}
              {correction.from && correction.from.length > 0
                ? ` · ${tr('teamLog.from', { names: correction.from.map(nameOf).join(', ') })}`
                : ''}
            </Text>
          ))}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderRadius: radius.card, padding: 14, gap: 8 },
  meta: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  roles: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    borderRadius: radius.sm,
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  section: { gap: 4, paddingTop: 4 },
});
