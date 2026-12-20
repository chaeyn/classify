import type { Choice, ChoiceAnswer, Message } from '../protocol';

export type ChoiceCardShown =
  | { readonly state: 'open' }
  | { readonly state: 'picked'; readonly key: string }
  | { readonly state: 'text' };

export function shownOf(
  card: Pick<Choice, 'answer'>,
  sent: string | null,
): ChoiceCardShown {
  if (card.answer?.by === 'option') return { state: 'picked', key: card.answer.key };
  if (card.answer?.by === 'text') return { state: 'text' };
  return sent === null ? { state: 'open' } : { state: 'picked', key: sent };
}

export type ChoiceReply = { readonly text: string; readonly replyTo?: string };

export function answerFor(card: Choice, cardId: string, reply: ChoiceReply): ChoiceAnswer {
  if (reply.replyTo !== cardId) return { by: 'text' };
  const picked = card.options.find((option) => option.label === reply.text.trim());
  return picked === undefined ? { by: 'text' } : { by: 'option', key: picked.key };
}

export function demoChoiceAnswers(
  messages: readonly Message[],
  reply: ChoiceReply,
): Record<string, ChoiceAnswer> {
  const cards = messages.flatMap((message) =>
    message.kind === 'assistant' && message.choice && message.choice.answer === undefined
      ? [{ id: message.id, card: message.choice }]
      : [],
  );
  const replied = cards.filter((entry) => entry.id === reply.replyTo);
  const targets = replied.length > 0 ? replied : cards;
  const answers: Record<string, ChoiceAnswer> = {};
  for (const { id, card } of targets) answers[id] = answerFor(card, id, reply);
  return answers;
}
