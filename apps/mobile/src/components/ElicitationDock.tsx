import { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import {
  elicitationCards,
  pruneLocalOutcomes,
  rememberLocalOutcome,
  type ElicitationOutcome,
  type LocalElicitationOutcomes,
  type ResolvedElicitationCard,
} from '../lib/elicitations';
import { useServerFeature } from '../lib/server';
import { useClassify } from '../lib/store';
import type { Bot, Elicitation } from '../protocol';
import { ElicitationCard, ElicitationResolvedCard } from './ElicitationCard';

export type ElicitationBoard = {
  readonly pending: readonly Elicitation[];
  readonly resolved: readonly ResolvedElicitationCard[];
  readonly now: number;
  readonly bots: Readonly<Record<string, Bot>>;
  readonly visible: boolean;
  readonly remember: (item: Elicitation, outcome: ElicitationOutcome) => void;
};

export function useElicitationBoard(conversationIds: readonly string[]): ElicitationBoard {
  const listFeature = useServerFeature('elicitation.list');
  const items = useClassify((s) => s.elicitations);
  const bots = useClassify((s) => s.bots);
  const [now, setNow] = useState(() => Date.now());
  const [local, setLocal] = useState<LocalElicitationOutcomes>({});
  const scoped = Object.values(items);
  const cards = elicitationCards({
    items: scoped,
    conversationIds: new Set(conversationIds),
    local,
    now,
  });
  const active = cards.pending.length > 0 || cards.resolved.length > 0;

  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = setInterval(() => {
      const at = Date.now();
      setNow(at);
      setLocal((current) => pruneLocalOutcomes(current, at));
    }, 1000);
    return () => clearInterval(timer);
  }, [active]);

  const remember = (item: Elicitation, outcome: ElicitationOutcome) => {
    const at = Date.now();
    setNow(at);
    setLocal((current) => rememberLocalOutcome(current, item, outcome, at));
  };

  const visible =
    listFeature !== 'missing' && (cards.pending.length > 0 || cards.resolved.length > 0);
  return {
    pending: cards.pending,
    resolved: cards.resolved,
    now,
    bots,
    visible,
    remember,
  };
}

export function ElicitationDock({ board }: { readonly board: ElicitationBoard }) {
  if (!board.visible) return null;
  return (
    <View style={styles.dock}>
      {board.pending.map((item) => (
        <ElicitationCard
          key={`pending:${item.id}`}
          item={item}
          now={board.now}
          botName={board.bots[item.bot]?.name}
          onLocalOutcome={board.remember}
        />
      ))}
      {board.resolved.map((card) => (
        <ElicitationResolvedCard
          key={`resolved:${card.item.id}`}
          item={card.item}
          outcome={card.outcome}
          botName={board.bots[card.item.bot]?.name}
        />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  dock: { marginTop: 14, marginBottom: 4, gap: 12 },
});
