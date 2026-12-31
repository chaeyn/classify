import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { useT, type MessageKey } from '../i18n';
import {
  featureMissingText,
  type HandoffChoice,
  type HandoffRoute,
  type RoutePart,
  type RoutePartState,
} from '../protocol';
import { useServerFeature } from '../lib/server';
import { answerHandoff, holdHandoff, undoHandoff } from '../lib/store';
import { handoffCounts, handoffHoldRequest, handoffRemainingSeconds } from '../lib/teamOps';
import { Text } from './Text';
import { radius, useTheme } from './theme';

const LINE: Record<RoutePartState, MessageKey> = {
  offered: 'chat.handoff.fits',
  handed: 'chat.handoff.handed',
  kept: 'chat.handoff.kept',
  undone: 'chat.handoff.undone',
};

type Answered = { readonly from: string; readonly route: HandoffRoute };

function reasonText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function HandoffRouteCard({
  route,
  present,
}: {
  route: HandoffRoute;
  present: boolean;
}) {
  const t = useTheme();
  const { t: tr } = useT();
  const answerFeature = useServerFeature('handoff.answer');
  const holdFeature = useServerFeature('handoff.hold');
  const [answered, setAnswered] = useState<Answered | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const routeKey = JSON.stringify(route);
  const shown = answered?.from === routeKey ? answered.route : route;
  const messageId = shown.message;
  const live = answerFeature === 'ready';
  const holdReady = holdFeature === 'ready';
  const counts = handoffCounts(shown);
  const running = counts && shown.expiresAt !== undefined;
  const hold = handoffHoldRequest(shown, present);

  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [running]);

  useEffect(() => {
    if (!holdReady || hold === null) return;
    let current = true;
    void holdHandoff(messageId, hold).then(
      (next) => {
        if (current) setAnswered({ from: routeKey, route: next });
      },
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [holdReady, hold, messageId, routeKey]);

  const act = async (
    work: () => Promise<HandoffRoute>,
    feature: 'handoff.answer' | 'handoff.undo',
  ) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const next = await work();
      setAnswered({ from: routeKey, route: next });
    } catch (e) {
      const code = (e as { code?: unknown } | null)?.code;
      if (code === 'unknown_method') {
        setError(featureMissingText({ side: 'server', feature }));
      } else {
        setError(tr('chat.handoff.couldnt', { error: reasonText(e) }));
      }
    } finally {
      setBusy(false);
    }
  };

  const line = (part: RoutePart) =>
    tr(LINE[part.state], {
      name: part.name,
      reason: part.reason || part.topic,
      topic: part.topic,
    });

  const answer = (choice: HandoffChoice) =>
    void act(() => answerHandoff(messageId, choice), 'handoff.answer');

  const notice = error ? (
    <Text variant="footnote" tone="danger" style={styles.error}>
      {error}
    </Text>
  ) : null;

  if (shown.mode === 'ask' && shown.parts.some((part) => part.state === 'offered')) {
    const remaining = handoffRemainingSeconds(shown, now);
    const offered = shown.parts.find((part) => part.state === 'offered');
    return (
      <View
        style={[styles.card, { backgroundColor: t.card, borderColor: t.border }]}
        accessibilityLabel={tr('chat.handoff.label')}
      >
        {shown.parts.map((part, index) => (
          <Text key={`${part.bot}-${index}`} variant="subhead" style={styles.cardLine}>
            {line(part)}
          </Text>
        ))}
        {remaining !== null ? (
          <Text variant="footnote" tone="tertiary" style={styles.countdown}>
            {shown.recommendation === 'keep'
              ? tr('chat.handoff.countdownKeep', { seconds: remaining })
              : tr('chat.handoff.countdownHand', {
                  name: offered?.name ?? '',
                  seconds: remaining,
                })}
          </Text>
        ) : null}
        {live ? (
          <View style={styles.actions}>
            <Pressable
              disabled={busy}
              onPress={() => answer('keep')}
              accessibilityRole="button"
              style={({ pressed }) => [
                styles.button,
                { backgroundColor: pressed ? t.elevatedHover : t.cardInset },
                busy && styles.dim,
              ]}
            >
              <Text variant="headline" weight="semibold">
                {tr('chat.handoff.keepHere')}
              </Text>
            </Pressable>
            <Pressable
              disabled={busy}
              onPress={() => answer('hand')}
              accessibilityRole="button"
              style={({ pressed }) => [
                styles.button,
                { backgroundColor: t.primary, opacity: busy ? 0.5 : pressed ? 0.85 : 1 },
              ]}
            >
              <Text variant="headline" weight="semibold" tone="onPrimary">
                {tr(shown.seconds === undefined ? 'chat.handoff.handOver' : 'chat.handoff.handOverNow')}
              </Text>
            </Pressable>
          </View>
        ) : null}
        {notice}
      </View>
    );
  }

  return (
    <View style={styles.row}>
      {shown.parts.map((part, index) => (
        <View key={`${part.bot}-${index}`} style={styles.rowLine}>
          <Text variant="footnote" tone="tertiary" style={styles.rowText}>
            {line(part)}
          </Text>
          {live && shown.mode === 'auto' && part.state === 'handed' && part.replied !== true ? (
            <Pressable
              disabled={busy}
              onPress={() => void act(() => undoHandoff(messageId, part.bot), 'handoff.undo')}
              hitSlop={8}
              accessibilityRole="button"
            >
              <Text variant="footnote" weight="semibold" tone={busy ? 'tertiary' : 'secondary'}>
                {tr('chat.handoff.undo')}
              </Text>
            </Pressable>
          ) : null}
        </View>
      ))}
      {notice}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.card,
    padding: 16,
    marginTop: 14,
    marginBottom: 4,
    gap: 6,
  },
  cardLine: { lineHeight: 21 },
  countdown: { marginTop: 2 },
  actions: { flexDirection: 'row', gap: 10, marginTop: 10 },
  button: {
    flex: 1,
    height: 44,
    borderRadius: radius.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dim: { opacity: 0.5 },
  row: { marginVertical: 8, alignItems: 'center', gap: 4, paddingHorizontal: 12 },
  rowLine: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', justifyContent: 'center', gap: 8 },
  rowText: { textAlign: 'center' },
  error: { marginTop: 4 },
});
