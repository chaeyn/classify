import type { Bot, Conversation, Message } from '../protocol';

export type BotMessageProvenance = {
  readonly kind: 'inter_session';
  readonly sourceTool: 'bot.message';
  readonly sourceSessionKey?: string;
};

export type ThreadMessage = Message & {
  readonly provenance?: BotMessageProvenance;
  readonly senderId?: string;
  readonly senderName?: string;
};

export function teamMemberIds(team: Pick<Conversation, 'members' | 'seats'>): string[] {
  const ids: string[] = [];
  const add = (id: string) => {
    if (!ids.includes(id)) ids.push(id);
  };
  for (const member of team.members ?? []) add(member.bot);
  for (const seat of team.seats ?? []) add(seat.bot);
  return ids;
}

export type TeamThreadEntry = {
  readonly message: ThreadMessage;
  readonly speakerId: string | null;
  readonly postId?: string;
  readonly source: 'group' | 'direct';
};

const BOT_MESSAGE = /^Message from ([^\n]+)\n([\s\S]*)$/;

function fromBotMessage(message: Extract<Message, { kind: 'event' }>, bots: readonly Bot[]): ThreadMessage {
  const match = BOT_MESSAGE.exec(message.text);
  const header = match?.[1]?.trim() ?? '';
  const sender = bots.find((bot) => bot.name === header || bot.id === header);
  const resolved = sender?.name.trim() || header || 'another bot';
  const provenance: BotMessageProvenance = {
    kind: 'inter_session',
    sourceTool: 'bot.message',
    ...(sender ? { sourceSessionKey: `agent:${sender.id}:main` } : {}),
  };
  const base: ThreadMessage = {
    id: message.id,
    conversation: message.conversation,
    seq: message.seq,
    turn: message.turn,
    createdAt: message.createdAt,
    replaced: message.replaced,
    kind: 'assistant',
    text: match?.[2] ?? message.text,
    post: 'reply',
    attachments: [],
    model: null,
    ...(message.exchange ? { exchange: message.exchange } : {}),
    ...(message.team ? { team: message.team } : {}),
    senderName: resolved,
    ...(sender ? { senderId: sender.id } : {}),
    provenance,
  };
  return base;
}

function convert(raw: Message, bots: readonly Bot[]): ThreadMessage {
  if (raw.kind === 'event' && raw.type === 'bot-message') return fromBotMessage(raw, bots);
  return raw;
}

function isBotOrigin(message: ThreadMessage): boolean {
  return message.provenance?.sourceTool === 'bot.message';
}

function botIdFromSessionKey(key: string | undefined): string | null {
  return key === undefined ? null : (/^agent:([^:]+):/.exec(key)?.[1] ?? null);
}

function isPlanInput(message: ThreadMessage): boolean {
  return message.kind === 'user' && message.planInput === true;
}

function isPlanStep(message: ThreadMessage): boolean {
  return message.kind === 'assistant' && message.planStep !== undefined;
}

function timeOf(message: ThreadMessage): number {
  const parsed = Date.parse(message.createdAt);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function mergeTeamThread(input: {
  team: Pick<Conversation, 'id' | 'bot' | 'members' | 'seats'>;
  bots: Readonly<Record<string, Bot>>;
  teamMessages: readonly Message[];
  memberMessages: Readonly<Record<string, readonly Message[]>>;
}): TeamThreadEntry[] {
  const team = input.team;
  const botList = Object.values(input.bots);
  const rows: (TeamThreadEntry & { rank: number; seq: number })[] = [];
  let seq = 0;
  for (const raw of input.teamMessages) {
    if (raw.replaced) continue;
    const message = convert(raw, botList);
    if (isPlanInput(message)) continue;
    const botReply = message.team?.conversation === team.id && isBotOrigin(message);
    rows.push({
      message,
      speakerId:
        message.kind === 'assistant'
          ? botReply
            ? (message.senderId ??
              botIdFromSessionKey(message.provenance?.sourceSessionKey) ??
              team.bot)
            : team.bot
          : null,
      source: 'group',
      ...(botReply && message.team ? { postId: message.team.post } : {}),
      rank: 0,
      seq: seq++,
    });
  }
  const seatConversation = new Map<string, string>();
  for (const seat of team.seats ?? []) seatConversation.set(seat.bot, seat.conversation);
  const memberIds: string[] = [];
  const addMember = (id: string) => {
    if (!memberIds.includes(id)) memberIds.push(id);
  };
  for (const member of team.members ?? []) addMember(member.bot);
  for (const seat of team.seats ?? []) addMember(seat.bot);
  for (const botId of memberIds) {
    const seat = seatConversation.get(botId);
    for (const raw of input.memberMessages[botId] ?? []) {
      if (raw.replaced) continue;
      const message = convert(raw, botList);
      if (isPlanInput(message) || isPlanStep(message)) continue;
      const tag = message.team;
      if (tag && (tag.role === 'work' || tag.role === 'read')) continue;
      if (tag && tag.conversation === team.id && isBotOrigin(message)) {
        rows.push({
          message,
          speakerId:
            message.senderId ?? botIdFromSessionKey(message.provenance?.sourceSessionKey) ?? botId,
          source: 'direct',
          postId: tag.post,
          rank: 2,
          seq: seq++,
        });
        continue;
      }
      if (tag) {
        if (message.kind !== 'assistant' || tag.conversation !== team.id) continue;
        rows.push({
          message,
          speakerId: botId,
          source: 'direct',
          postId: tag.post,
          rank: 2,
          seq: seq++,
        });
        continue;
      }
      const failedSeatReply = message.kind === 'event' && message.type === 'turn-failed';
      if (seat !== undefined && (message.kind === 'assistant' || failedSeatReply) && !isBotOrigin(message)) {
        rows.push({
          message,
          speakerId: botId,
          source: 'direct',
          rank: 2,
          seq: seq++,
        });
      }
    }
  }
  return rows
    .sort((a, b) => timeOf(a.message) - timeOf(b.message) || a.rank - b.rank || a.seq - b.seq)
    .map(({ rank: _rank, seq: _seq, ...entry }) => entry);
}
