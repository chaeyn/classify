import Constants from 'expo-constants';
import { useSyncExternalStore } from 'react';
import { AppState } from 'react-native';
import {
  MEDIA_DEVICE_HEADER,
  MEDIA_EXPIRES_HEADER,
  MEDIA_NAME_HEADER,
  MEDIA_SIGNATURE_HEADER,
  MEDIA_URL_TTL_SECONDS,
  encodeMediaName,
  mediaSignedText,
  type Approval,
  type Attachment,
  type Bot,
  type Conversation,
  type Elicitation,
  type ElicitationAction,
  type EventFrame,
  type HandoffChoice,
  type HandoffRoute,
  type Message,
  type Params,
  type QueuedItem,
  type ReplySuggestion,
  type Result,
  type SuggestionEvent,
  type TeamRoute,
  type TeamRouteLogRow,
  type Turn,
} from '../protocol';
import { teamMemberIds } from './teams';
import {
  WORKER_LOAD_CONCURRENCY,
  mapWithConcurrency,
  replaceScopedWorkers,
  upsertWorker,
  workerBotListParams,
  workerListGate,
  workerTeamListParams,
  type WorkerRecord,
} from './workers';
import { demoChoiceAnswers } from '../components/choiceCardState';
import { applyQueueAction, createComposerDrafts, type MessageSearchHit, type QueueAction } from './chatExtras';
import { checkAddress, ClassifyClient, RequestError, type ConnectionState } from './client';
import {
  classifyElicitationAnswerError,
  dropElicitation,
  elicitationAnswerParams,
  elicitationMethodSupported,
  pendingElicitationsById,
  sendElicitationAnswer,
  upsertElicitation,
  type ElicitationAnswerResult,
} from './elicitations';
import { clearIdentity, clearPairing, loadIdentity, loadPairing, savePairing, type Pairing } from './identity';
import { DEMO, demoApprovals, demoBots, demoCall, demoConversations, demoMessagesWithRoute, demoPins, demoResearchMessages, demoRouteLog } from './demo';
import { pairWithServer } from './pair';
import { pushConnected, unregisterPush } from './push';
import {
  applyReactionEvent,
  reactionViews,
  restoreReactionPage,
  toggleReaction as toggleReactionView,
  type ReactionActorState,
  type ReactionView,
} from './reactions';
import { createRosterTimer, type RosterCacheEntry, type RosterData, type RosterScope, type RosterTimingSnapshot } from './rosterCache';
import { rosterCache } from './rosterCacheFiles';
import { currentLanguage, t } from '../i18n';
import { AVATAR_COLORS, AVATAR_IDS } from '../avatar/appearance';
import {
  answerHandoffRoute,
  applyTeamClassifying,
  holdHandoffRoute,
  normalizeTeamMembers,
  reroutedTeamRoute,
  syncRouteLogWithRoute,
  undoHandoffRoute,
  type TeamClassifyingEntry,
} from './teamOps';

export type Draft = { turn: string; message: string; text: string };

export type ChatState = {

  messages: Record<string, Message>;
  turns: Record<string, Turn>;
  queue: readonly QueuedItem[];

  draft: Draft | null;
  more: boolean;
  loading: boolean;
};

export type RouteLogState = {
  rows: readonly TeamRouteLogRow[];
  loading: boolean;
  error: string | null;
  loaded: boolean;
};

export type State = {
  booted: boolean;
  pairing: Pairing | null;
  connection: ConnectionState | null;
  bots: Record<string, Bot>;
  conversations: Record<string, Conversation>;
  approvals: Record<string, Approval>;
  elicitations: Record<string, Elicitation>;
  workers: WorkerRecord;
  workerNotice: 'outdated' | null;
  features: readonly string[] | null | undefined;

  pins: readonly string[];
  hidden: readonly string[];
  chats: Record<string, ChatState>;
  reactions: Record<string, ReactionView[]>;
  classifying: Readonly<Record<string, TeamClassifyingEntry>>;
  routeLog: RouteLogState;
  rosterCached: boolean;
  rosterCachedAt: string | null;
};

const APP_VERSION = Constants.expoConfig?.version ?? '0.1.0';

let state: State = {
  booted: false,
  pairing: null,
  connection: null,
  bots: {},
  conversations: {},
  approvals: {},
  elicitations: {},
  workers: {},
  workerNotice: null,
  features: undefined,
  pins: [],
  hidden: [],
  chats: {},
  reactions: {},
  classifying: {},
  routeLog: { rows: [], loading: false, error: null, loaded: false },
  rosterCached: false,
  rosterCachedAt: null,
};
export const composerDrafts = createComposerDrafts();
const listeners = new Set<() => void>();
let client: ClassifyClient | null = null;
let reactionActors: ReactionActorState = {};
const elicitationInFlight = new Set<string>();
const droppedElicitations = new Set<string>();
const rosterTimer = createRosterTimer();
let rosterDataId: string | null = null;
let serverDataId: string | null = null;
let workerEpoch = 0;
const workerRequests = new Map<string, Promise<void>>();

function resetWorkerLoads(): void {
  workerEpoch += 1;
  workerRequests.clear();
}

export function getRosterTiming(): RosterTimingSnapshot {
  return rosterTimer.snapshot();
}

function resetReactions(): void {
  reactionActors = {};
  set((s) => ({ ...s, reactions: {} }));
}

function set(update: (s: State) => State): void {
  state = update(state);
  for (const listener of listeners) listener();
}

export function useClassify<T>(select: (s: State) => T): T {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => select(state),
  );
}

export function getClient(): ClassifyClient {
  if (!client) throw new Error('not paired');
  return client;
}

export function getClassifyState(): State {
  return state;
}

export function isPaired(): boolean {
  return state.pairing !== null;
}

export function newId(prefix: string): string {
  const random = Math.random().toString(36).slice(2, 10);
  return `${prefix}-${Date.now().toString(36)}-${random}`;
}

function scopeOf(pairing: Pairing): RosterScope {
  return { url: pairing.url, device: pairing.device };
}

function sameScope(pairing: Pairing | null, other: Pairing): boolean {
  return pairing !== null && pairing.url === other.url && pairing.device === other.device;
}

function hasRoster(s: State): boolean {
  return Object.keys(s.bots).length > 0 || Object.keys(s.conversations).length > 0;
}

function indexedBots(bots: readonly Bot[]): Record<string, Bot> {
  return Object.fromEntries(bots.map((b) => [b.id, b]));
}

function indexedConversations(conversations: readonly Conversation[]): Record<string, Conversation> {
  return Object.fromEntries(conversations.map((c) => [c.id, c]));
}

function clearedRoster(s: State): State {
  return {
    ...s,
    bots: {},
    conversations: {},
    approvals: {},
    elicitations: {},
    workers: {},
    workerNotice: null,
    features: undefined,
    pins: [],
    hidden: [],
    chats: {},
    reactions: {},
    classifying: {},
    routeLog: { rows: [], loading: false, error: null, loaded: false },
    rosterCached: false,
    rosterCachedAt: null,
  };
}

function withCachedRoster(s: State, entry: RosterCacheEntry): State {
  return {
    ...s,
    bots: indexedBots(entry.bots),
    conversations: indexedConversations(entry.conversations),
    pins: entry.pins,
    hidden: entry.hidden,
    rosterCached: true,
    rosterCachedAt: entry.savedAt,
  };
}

async function readCachedRoster(pairing: Pairing): Promise<RosterCacheEntry | null> {
  if (DEMO) return null;
  try {
    return await rosterCache.read(scopeOf(pairing));
  } catch {
    return null;
  }
}

function currentDataId(): string | undefined {
  return rosterDataId ?? serverDataId ?? undefined;
}

function applyServerDataId(pairing: Pairing, dataId: string | undefined): void {
  if (DEMO || dataId === undefined) return;
  const previous = rosterDataId ?? serverDataId;
  if (previous !== null && previous !== dataId) {
    rosterDataId = dataId;
    serverDataId = dataId;
    reactionActors = {};
    elicitationInFlight.clear();
    droppedElicitations.clear();
    resetWorkerLoads();
    void rosterCache.discard(scopeOf(pairing)).catch(() => {});
    set((s) => clearedRoster(s));
    return;
  }
  serverDataId = dataId;
  if (rosterDataId === null) rosterDataId = dataId;
}

export async function boot(): Promise<void> {
  if (DEMO) {
    const elicitations = (demoCall('elicitation.list', {}) as Result<'elicitation.list'>).elicitations;
    const workers = (demoCall('worker.list', {}) as Result<'worker.list'>).workers;
    set((s) => ({
      ...s,
      booted: true,
      pairing: { url: 'wss://demo', device: 'demo', name: 'Test iPhone' },
      connection: { kind: 'connected' },
      bots: Object.fromEntries(demoBots.map((b) => [b.id, b])),
      conversations: Object.fromEntries(demoConversations.map((c) => [c.id, c])),
      approvals: Object.fromEntries(demoApprovals.map((a) => [a.id, a])),
      elicitations: pendingElicitationsById(elicitations),
      workers: Object.fromEntries(workers.map((worker) => [worker.id, worker])),
      workerNotice: null,
      features: null,
      pins: demoPins,
      hidden: [],
      rosterCached: false,
      rosterCachedAt: null,
    }));
    return;
  }
  resetWorkerLoads();
  rosterTimer.start();
  const pairing = await loadPairing().catch(() => null);
  if (!pairing) {
    rosterDataId = null;
    serverDataId = null;
    set((s) => clearedRoster({ ...s, booted: true, pairing: null, connection: null }));
    return;
  }
  const cached = await readCachedRoster(pairing);
  if (cached) rosterTimer.firstList();
  rosterDataId = cached?.dataId ?? null;
  serverDataId = null;
  set((s) => {
    const base = clearedRoster({ ...s, booted: true, pairing, connection: { kind: 'connecting' } });
    return cached ? withCachedRoster(base, cached) : base;
  });
  await connect(pairing);
}

export async function pair(input: {
  url: string;
  code: string;
  name: string;
  headers?: Record<string, string>;
}): Promise<string | null> {
  const identity = await loadIdentity();
  const outcome = await pairWithServer({ ...input, publicKey: identity.publicKey });
  if (!outcome.ok) return outcome.error;
  const previous = state.pairing;
  const pairing: Pairing = { url: input.url, device: outcome.device, name: input.name, headers: input.headers };
  if (previous && !DEMO) await rosterCache.discard(scopeOf(previous)).catch(() => {});
  await savePairing(pairing);
  rosterDataId = null;
  serverDataId = null;
  resetWorkerLoads();
  set((s) => clearedRoster({ ...s, pairing, connection: { kind: 'connecting' } }));
  await connect(pairing);
  return null;
}

export type BotPatch = Omit<Params<'bot.update'>, 'id' | 'key'>;

export async function updateBot(id: string, patch: BotPatch): Promise<void> {
  const current = state.bots[id];
  if (!current) return;
  const next: Bot = DEMO
    ? ({ ...current, ...patch, appearance: { ...current.appearance, ...patch.appearance } } as Bot)
    : await getClient().request('bot.update', { id, key: newId('k'), ...patch });
  set((s) => ({ ...s, bots: { ...s.bots, [id]: next } }));
}

export async function renameThisDevice(name: string): Promise<void> {
  const pairing = state.pairing;
  if (!pairing) return;
  if (!DEMO) await getClient().request('device.rename', { id: pairing.device, name, key: newId('k') });
  const next = { ...pairing, name };
  if (!DEMO) await savePairing(next);
  set((s) => ({ ...s, pairing: next }));
}

export async function unpair(): Promise<void> {
  void unregisterPush();
  client?.stop();
  client = null;
  await clearPairing();
  await clearIdentity();
  composerDrafts.clear();
  resetReactions();
  elicitationInFlight.clear();
  droppedElicitations.clear();
  await rosterCache.discardAll().catch(() => {});
  rosterDataId = null;
  serverDataId = null;
  resetWorkerLoads();
  set((s) => clearedRoster({ ...s, pairing: null, connection: null }));
}

export async function changeAddress(url: string): Promise<string | null> {
  const pairing = state.pairing;
  if (!pairing || DEMO) return null;
  const next: Pairing = { ...pairing, url };
  const failure = await checkAddress(next, await loadIdentity());
  if (failure !== null) return failure;
  await rosterCache.discard(scopeOf(pairing)).catch(() => {});
  await savePairing(next);
  client?.stop();
  client = null;
  reactionActors = {};
  elicitationInFlight.clear();
  droppedElicitations.clear();
  rosterDataId = null;
  serverDataId = null;
  resetWorkerLoads();
  const cached = await readCachedRoster(next);
  rosterDataId = cached?.dataId ?? null;
  set((s) => {
    const base = clearedRoster({ ...s, pairing: next, connection: { kind: 'connecting' } });
    return cached ? withCachedRoster(base, cached) : base;
  });
  await connect(next);
  return null;
}

export function reconnect(): void {
  client?.kick();
  if (client && state.connection?.kind === 'refused') client.start();
}

async function connect(pairing: Pairing): Promise<void> {
  client?.stop();
  const identity = await loadIdentity();
  const next: ClassifyClient = new ClassifyClient(pairing, identity, {
    onState: (connection) =>
      set((s) => {
        if (connection.kind === 'connected') return { ...s, connection };
        if (s.rosterCached || hasRoster(s)) return { ...s, connection, rosterCached: true };
        return { ...s, connection };
      }),
    onConnected: ({ dataId }) => {
      if (client !== next) return;
      set((s) => (Object.keys(s.classifying).length > 0 ? { ...s, classifying: {} } : s));
      applyServerDataId(pairing, dataId);
      set((s) => (hasRoster(s) || s.rosterCached ? { ...s, rosterCached: true } : s));
      void reloadAll();
      void pushConnected(next);
    },
    onReset: () => {
      if (client !== next) return;
      set((s) => (Object.keys(s.classifying).length > 0 ? { ...s, classifying: {} } : s));
      set((s) => ({ ...s, rosterCached: false, rosterCachedAt: null, workers: {}, workerNotice: null }));
      void reloadAll();
    },
    onEvent: (frame) => {
      if (client === next) applyEvent(frame);
    },
  });
  client = next;
  client.start();
}

AppState.addEventListener('change', (next) => {
  if (next === 'active') client?.kick();
});

async function reloadAll(): Promise<void> {
  const c = client;
  const pairing = state.pairing;
  if (!c || !pairing) return;
  const scope = scopeOf(pairing);
  let applied = false;
  resetReactions();
  resetWorkerLoads();
  try {
    const features = c
      .request('app.version', { version: APP_VERSION, minServer: APP_VERSION })
      .then((version) => version.features ?? null)
      .catch(() => null);
    const prefsPromise = c.request('prefs.get', {}).catch((error: unknown) => {
      if (__DEV__) console.warn('classify: prefs failed', error);
      return null;
    });
    const [list, approvals, supported, prefs] = await Promise.all([
      c.request('bot.list', {}),
      c.request('approval.list', {}),
      features,
      prefsPromise,
    ]);
    if (client !== c || !sameScope(state.pairing, pairing)) return;
    set((s) => ({
      ...s,
      bots: indexedBots(list.bots),
      conversations: indexedConversations(list.conversations),
      approvals: Object.fromEntries(approvals.approvals.map((a) => [a.id, a])),
      workerNotice: null,
      features: supported,
      ...(prefs ? { pins: prefs.pins, hidden: prefs.hidden ?? [] } : {}),
      rosterCached: false,
      rosterCachedAt: null,
    }));
    applied = true;
    rosterTimer.firstList();
    rosterTimer.serverSync();
    if (prefs) {
      const data: RosterData = {
        bots: list.bots,
        conversations: list.conversations,
        pins: prefs.pins,
        hidden: prefs.hidden ?? [],
      };
      void rosterCache.write(scope, data, currentDataId()).catch(() => {});
    }
    if (elicitationMethodSupported(supported, 'elicitation.list')) {
      try {
        const result = await c.request('elicitation.list', {});
        elicitationInFlight.clear();
        droppedElicitations.clear();
        set((s) => ({ ...s, elicitations: pendingElicitationsById(result.elicitations) }));
      } catch (error) {
        if (__DEV__) console.warn('classify: elicitations failed', error);
        elicitationInFlight.clear();
        droppedElicitations.clear();
        set((s) => (Object.keys(s.elicitations).length > 0 ? { ...s, elicitations: {} } : s));
      }
    } else {
      elicitationInFlight.clear();
      droppedElicitations.clear();
      set((s) => (Object.keys(s.elicitations).length > 0 ? { ...s, elicitations: {} } : s));
    }
    if (workerListGate(true, supported) === 'ready') void loadAllWorkers();
    await reloadOpenChats();
  } catch (error) {
    if (__DEV__) console.warn('classify: reload failed', error);
    if (!applied) set((s) => (hasRoster(s) ? { ...s, rosterCached: true } : s));
  }
  if (state.routeLog.loaded) void loadTeamRouteLog().catch(() => undefined);
}

function addConversation(conv: Conversation): void {
  set((s) => ({ ...s, conversations: { ...s.conversations, [conv.id]: conv } }));
}

function blankConversation(id: string, bot: string, kind: Conversation['kind'], extra: Partial<Conversation> = {}): Conversation {
  return {
    id, bot, kind, title: null, model: null, effort: null, permission: null, lastSeq: 0, readSeq: 0, unread: 0,
    lastAt: new Date().toISOString(), preview: null, ...extra,
  } as Conversation;
}

export async function openQuickChat(bot: string): Promise<string> {
  if (DEMO) {
    const existing = Object.values(state.conversations).find((c) => c.kind === 'quick' && c.bot === bot);
    if (existing) return existing.id;
    const conv = blankConversation(newId('q'), bot, 'quick');
    addConversation(conv);
    return conv.id;
  }
  const { conversation } = await getClient().request('quick.open', { bot });
  addConversation(conversation);
  return conversation.id;
}

export const TEAM_MIN = 2;
export const TEAM_MAX = 8;

export async function createTeam(input: { title: string; coordinator: string; members: readonly string[] }): Promise<string> {
  const members = [input.coordinator, ...input.members.filter((m) => m !== input.coordinator)];
  const id = newId('team');
  const conv = DEMO
    ? blankConversation(id, input.coordinator, 'team', {
        title: input.title,
        members: members.map((bot) => ({ bot, role: bot === input.coordinator ? 'leader' : 'member' })),
        seats: members.map((bot) => {
          const current = state.bots[bot];
          const model = current?.chain[0];
          const effort = current?.effort ?? null;
          return {
            bot,
            conversation: newId('seat'),
            ...(model ? { model } : {}),
            ...(effort ? { effort } : {}),
          };
        }),
      } as Partial<Conversation>)
    : await getClient().request('team.create', { id, title: input.title, coordinator: input.coordinator, members });
  addConversation(conv);
  return conv.id;
}

const pick = <T,>(list: readonly T[]): T => list[Math.floor(Math.random() * list.length)];

export async function createBot(input: { name: string; template?: string; role?: string }): Promise<string> {
  const appearance = { avatar: pick(AVATAR_IDS), color: pick(AVATAR_COLORS).body, ...(input.role ? { role: input.role } : {}) };
  const conversation = newId('c');
  const id = newId('bot');
  let bot: Bot;
  if (DEMO) {
    bot = { ...demoBots[1], id, name: input.name, appearance, orchestrator: false, createdAt: new Date().toISOString() } as Bot;
  } else {
    const params: Params<'bot.create'> = {
      id,
      name: input.name,
      conversation,
      appearance,
      greet: true,
      ...(input.template ? { template: input.template } : {}),
    };
    bot = await getClient()
      .request('bot.create', { ...params, greetingLanguage: currentLanguage() })
      .catch((e: unknown) => {
        if (e instanceof RequestError && e.code === 'invalid_params') return getClient().request('bot.create', params);
        throw e;
      });
  }
  set((s) => ({
    ...s,
    bots: { ...s.bots, [bot.id]: bot },
    conversations: s.conversations[conversation] ? s.conversations : { ...s.conversations, [conversation]: blankConversation(conversation, bot.id, 'main') },
  }));
  return conversation;
}

export function canDeleteConversation(conv: Conversation): boolean {
  return conv.kind === 'quick' || conv.kind === 'team';
}

export async function deleteConversation(conv: Conversation): Promise<void> {
  if (!DEMO) {
    if (conv.kind === 'quick') await getClient().request('quick.clear', { bot: conv.bot });
    else if (conv.kind === 'team') await getClient().request('team.delete', { id: conv.id, key: newId('k') });
    else throw new Error(t('home.cantDelete'));
  }
  composerDrafts.remove(conv.id);
  set((s) => {
    const conversations = { ...s.conversations };
    delete conversations[conv.id];
    const seatIds = new Set((conv.seats ?? []).map((seat) => seat.conversation));
    const chats = Object.fromEntries(
      Object.entries(s.chats).filter(
        ([conversation]) => conversation !== conv.id && !seatIds.has(conversation),
      ),
    );
    return {
      ...s,
      conversations,
      chats,
      routeLog:
        conv.kind === 'team'
          ? { ...s.routeLog, rows: s.routeLog.rows.filter((row) => row.conversation !== conv.id) }
          : s.routeLog,
    };
  });
}

export async function deleteBot(bot: string): Promise<void> {
  if (!DEMO) await getClient().request('bot.delete', { id: bot, key: newId('k') });
  set((s) => {
    const bots = { ...s.bots };
    delete bots[bot];
    const conversations = Object.fromEntries(Object.entries(s.conversations).filter(([, c]) => c.bot !== bot));
    return { ...s, bots, conversations, pins: s.pins.filter((p) => p !== bot) };
  });
}

export async function togglePin(bot: string): Promise<void> {
  const pins = state.pins.includes(bot) ? state.pins.filter((p) => p !== bot) : [...state.pins, bot];
  const before = state.pins;
  set((s) => ({ ...s, pins }));
  if (DEMO) return;
  try {
    const result = await getClient().request('prefs.pins.set', { pins, key: newId('k') });
    set((s) => ({ ...s, pins: result.pins }));
  } catch (error) {
    set((s) => ({ ...s, pins: before }));
    throw error;
  }
}

async function reloadOpenChats(): Promise<void> {
  await Promise.all(Object.keys(state.chats).map((id) => openChat(id, true)));
}

function emptyChat(): ChatState {
  return { messages: {}, turns: {}, queue: [], draft: null, more: false, loading: true };
}

function updateChat(conversation: string, update: (c: ChatState) => ChatState): void {
  set((s) => {
    const chat = s.chats[conversation];
    if (!chat) return s;
    return { ...s, chats: { ...s.chats, [conversation]: update(chat) } };
  });
}

export async function openChat(conversation: string, force = false): Promise<void> {
  if (state.chats[conversation] && !force) return;
  if (DEMO) {
    const source = conversation === 'c-research' ? demoResearchMessages : demoConversations.some((c) => c.id === conversation) ? demoMessagesWithRoute : [];
    const messages = Object.fromEntries(
      source
        .map((m) => ({ ...m, conversation }))
        .map((m) => [m.id, m as Message]),
    );
    const result = demoCall('conversation.queue.list', { conversation }) as Result<'conversation.queue.list'>;
    set((s) => ({
      ...s,
      chats: { ...s.chats, [conversation]: { ...emptyChat(), messages, queue: result.items, loading: false } },
    }));
    return;
  }
  if (!state.chats[conversation]) set((s) => ({ ...s, chats: { ...s.chats, [conversation]: emptyChat() } }));
  if (!client?.connected) return;
  void loadWorkersForConversation(conversation);
  await Promise.all([
    loadChatPage(conversation),
    state.conversations[conversation]?.kind === 'seat' ? Promise.resolve() : loadQueue(conversation),
  ]);
  if (state.conversations[conversation]?.kind === 'team') await openTeamSeats(conversation);
}

function canLoadWorkers(): boolean {
  if (state.workerNotice === 'outdated') return false;
  return workerListGate(state.connection?.kind === 'connected', state.features) === 'ready';
}

function handleWorkerFailure(error: unknown): void {
  if (error instanceof RequestError && (error.code === 'unknown_method' || error.code === 'outdated')) {
    set((s) =>
      s.workerNotice === 'outdated' && Object.keys(s.workers).length === 0
        ? s
        : { ...s, workerNotice: 'outdated', workers: {} },
    );
    return;
  }
  if (__DEV__) console.warn('classify: worker.list failed', error);
}

async function loadWorkersForBot(botId: string): Promise<void> {
  if (!canLoadWorkers()) return;
  const c = client;
  if (!DEMO && !c?.connected) return;
  const key = `bot:${botId}`;
  const existing = workerRequests.get(key);
  if (existing) return existing;
  const epoch = workerEpoch;
  let task: Promise<void> | undefined;
  task = (async () => {
    try {
      const params: Params<'worker.list'> = workerBotListParams(botId, Date.now());
      const result = await (DEMO ? demoCall('worker.list', params) : c!.request('worker.list', params));
      if (!DEMO && (client !== c || epoch !== workerEpoch)) return;
      const listed = result as Result<'worker.list'>;
      set((s) => {
        const workers = replaceScopedWorkers(s.workers, new Set([botId]), listed.workers);
        return workers === s.workers ? s : { ...s, workers };
      });
    } catch (error) {
      if (!DEMO && (client !== c || epoch !== workerEpoch)) return;
      handleWorkerFailure(error);
    } finally {
      if (workerRequests.get(key) === task) workerRequests.delete(key);
    }
  })();
  workerRequests.set(key, task);
  return task;
}

async function loadWorkersForTeam(teamId: string): Promise<void> {
  if (!canLoadWorkers()) return;
  const c = client;
  if (!DEMO && !c?.connected) return;
  const conversation = state.conversations[teamId];
  if (!conversation || conversation.kind !== 'team') return;
  const memberIds = teamMemberIds(conversation);
  const key = `team:${teamId}`;
  const existing = workerRequests.get(key);
  if (existing) return existing;
  const epoch = workerEpoch;
  let task: Promise<void> | undefined;
  task = (async () => {
    try {
      const params: Params<'worker.list'> = workerTeamListParams(teamId, Date.now());
      const result = await (DEMO ? demoCall('worker.list', params) : c!.request('worker.list', params));
      if (!DEMO && (client !== c || epoch !== workerEpoch)) return;
      const listed = result as Result<'worker.list'>;
      const bots = new Set<string>([...memberIds, ...listed.workers.map((worker) => worker.bot)]);
      set((s) => {
        const workers = replaceScopedWorkers(s.workers, bots, listed.workers);
        return workers === s.workers ? s : { ...s, workers };
      });
    } catch (error) {
      if (!DEMO && (client !== c || epoch !== workerEpoch)) return;
      if (!DEMO && error instanceof RequestError && (error.code === 'invalid_params' || error.code === 'not_found')) {
        await mapWithConcurrency(memberIds, WORKER_LOAD_CONCURRENCY, (bot) => loadWorkersForBot(bot));
        return;
      }
      handleWorkerFailure(error);
    } finally {
      if (workerRequests.get(key) === task) workerRequests.delete(key);
    }
  })();
  workerRequests.set(key, task);
  return task;
}

async function loadWorkersForConversation(conversationId: string): Promise<void> {
  const conversation = state.conversations[conversationId];
  if (!conversation || conversation.kind === 'seat') return;
  if (conversation.kind === 'team') await loadWorkersForTeam(conversation.id);
  else await loadWorkersForBot(conversation.bot);
}

export async function loadAllWorkers(): Promise<void> {
  if (!canLoadWorkers()) return;
  const botIds = Object.keys(state.bots);
  if (botIds.length === 0) return;
  const epoch = workerEpoch;
  await mapWithConcurrency(botIds, WORKER_LOAD_CONCURRENCY, async (botId) => {
    if (epoch !== workerEpoch) return;
    await loadWorkersForBot(botId);
  });
}

async function loadQueue(conversation: string): Promise<void> {
  const c = client;
  if (!c?.connected) return;
  try {
    const { items } = await c.request('conversation.queue.list', { conversation });
    updateChat(conversation, (chat) => ({ ...chat, queue: items }));
  } catch (error) {
    if (__DEV__) console.warn('classify: queue failed', error);
  }
}

async function openTeamSeats(teamId: string): Promise<void> {
  const conversation = state.conversations[teamId];
  if (!conversation || conversation.kind !== 'team') return;
  await Promise.all((conversation.seats ?? []).map((seat) => openChat(seat.conversation)));
}

async function loadChatPage(conversation: string): Promise<void> {
  const c = client;
  if (!c?.connected) return;
  try {
    const page = await c.request('conversation.read', { conversation, limit: 50 });
    if (client !== c) return;
    restorePageReactions(page);
    updateChat(conversation, (chat) => {
      const messages = { ...chat.messages };
      for (const m of page.messages) messages[m.id] = m;
      const turns = { ...chat.turns };
      for (const t of page.turns) turns[t.id] = t;
      const running = page.turns.find((t) => (t.state === 'running' || t.state === 'queued') && t.partial);
      const draft = running?.partial ? { turn: running.id, message: running.partial.message, text: running.partial.text } : chat.draft;
      return { ...chat, messages, turns, draft, more: page.more, loading: false };
    });
  } catch (error) {
    updateChat(conversation, (chat) => ({ ...chat, loading: false }));
    if (__DEV__) console.warn('classify: read failed', error);
  }
}

export async function loadOlder(conversation: string): Promise<void> {
  const conversationRow = state.conversations[conversation];
  if (conversationRow?.kind === 'team') {
    const seats = (conversationRow.seats ?? []).map((seat) => seat.conversation);
    await Promise.all([loadOlderPage(conversation), ...seats.map((seat) => loadOlderPage(seat))]);
    return;
  }
  await loadOlderPage(conversation);
}

async function loadOlderPage(conversation: string): Promise<void> {
  const chat = state.chats[conversation];
  if (!chat || !chat.more || chat.loading || !client?.connected) return;
  const oldest = Object.values(chat.messages).reduce<number | null>(
    (min, m) => (min === null || m.seq < min ? m.seq : min),
    null,
  );
  if (oldest === null) return;
  updateChat(conversation, (c) => ({ ...c, loading: true }));
  try {
    const source = client;
    const page = await source.request('conversation.read', { conversation, before: oldest, limit: 50 });
    if (client !== source) return;
    restorePageReactions(page);
    updateChat(conversation, (c) => {
      const messages = { ...c.messages };
      for (const m of page.messages) if (!messages[m.id]) messages[m.id] = m;
      return { ...c, messages, more: page.more, loading: false };
    });
  } catch {
    updateChat(conversation, (c) => ({ ...c, loading: false }));
  }
}

export async function sendMessage(
  conversation: string,
  text: string,
  attachments: Attachment[] = [],
  opts?: { replyTo?: string },
): Promise<void> {
  if (DEMO) {
    const id = newId('m');
    const chat = state.chats[conversation];
    const last = Object.values(chat?.messages ?? {}).reduce((n, m) => Math.max(n, m.seq), 0);
    const answers = demoChoiceAnswers(Object.values(chat?.messages ?? {}), {
      text,
      ...(opts?.replyTo ? { replyTo: opts.replyTo } : {}),
    });
    const row = {
      kind: 'user',
      id,
      conversation,
      seq: last + 1,
      turn: null,
      createdAt: new Date().toISOString(),
      replaced: false,
      text,
      attachments,
      ...(opts?.replyTo ? { replyTo: opts.replyTo } : {}),
    } as unknown as Message;
    updateChat(conversation, (c) => {
      const messages: Record<string, Message> = { ...c.messages, [id]: row };
      for (const [cardId, answer] of Object.entries(answers)) {
        const card = messages[cardId];
        if (card?.kind === 'assistant' && card.choice) {
          messages[cardId] = { ...card, choice: { ...card.choice, answer } };
        }
      }
      return { ...c, messages };
    });
    return;
  }
  await getClient().request('conversation.send', {
    conversation,
    id: newId('m'),
    text,
    ...(attachments.length > 0 ? { attachments } : {}),
    ...(opts?.replyTo ? { replyTo: opts.replyTo } : {}),
  });
}

export type LocalFile = { uri: string; name: string; type: string };

const MEDIA_ID = /^[0-9a-f]{64}$/;

function mediaUrl(serverUrl: string): string {
  const match = /^(wss?|https?):\/\/([^/?#]+)/i.exec(serverUrl);
  if (!match) throw new Error(`not a server address: ${serverUrl}`);
  const secure = /^(wss|https)$/i.test(match[1]);
  return `${secure ? 'https' : 'http'}://${match[2]}/media`;
}

function storedAttachment(body: unknown): Attachment | null {
  if (typeof body !== 'object' || body === null) return null;
  const { id, name, type, size } = body as Record<string, unknown>;
  if (typeof id !== 'string' || !MEDIA_ID.test(id)) return null;
  if (typeof name !== 'string' || typeof type !== 'string') return null;
  if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0) return null;
  return { media: id, name, type, size };
}

export async function uploadFile(file: LocalFile): Promise<Attachment> {
  const data = await (await fetch(file.uri)).blob();
  if (DEMO) return { media: '0'.repeat(64), name: file.name, type: file.type, size: data.size };
  const pairing = state.pairing;
  if (!pairing || state.connection?.kind !== 'connected') throw new Error(t('client.disconnected'));
  const identity = await loadIdentity();
  const expires = Math.floor(Date.now() / 1000) + Math.floor(MEDIA_URL_TTL_SECONDS / 2);
  const signature = identity.sign(mediaSignedText({ method: 'PUT', pathname: '/media', expires, device: pairing.device }));
  const response = await fetch(mediaUrl(pairing.url), {
    method: 'PUT',
    headers: {
      ...pairing.headers,
      'content-type': file.type,
      [MEDIA_NAME_HEADER]: encodeMediaName(file.name),
      [MEDIA_DEVICE_HEADER]: pairing.device,
      [MEDIA_EXPIRES_HEADER]: String(expires),
      [MEDIA_SIGNATURE_HEADER]: signature,
    },
    body: data,
  });
  const reply: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const message = (reply as { error?: { message?: unknown } } | null)?.error?.message;
    throw new Error(typeof message === 'string' && message ? message : `the server answered ${response.status}`);
  }
  const attachment = storedAttachment(reply);
  if (!attachment) throw new Error('the server sent an unexpected reply');
  return attachment;
}

export async function stopTurn(conversation: string): Promise<void> {
  await getClient().request('conversation.stop', { conversation, key: newId('k') });
}

export async function searchMessages(
  query: string,
  opts?: { bot?: string; conversation?: string; limit?: number },
): Promise<MessageSearchHit[]> {
  const text = query.trim();
  if (text === '') return [];
  const params: Params<'message.search'> = {
    query: text,
    ...(opts?.bot ? { bot: opts.bot } : {}),
    ...(opts?.limit ? { limit: opts.limit } : {}),
  };
  if (DEMO) return [...(demoCall('message.search', params) as Result<'message.search'>).hits];
  const c = getClient();
  if (opts?.conversation) {
    try {
      const result = await c.request('message.search', { query: text, conversation: opts.conversation, limit: params.limit });
      return [...result.hits];
    } catch (error) {
      if (!(error instanceof RequestError && error.code === 'invalid_params')) throw error;
    }
  }
  const result = await c.request('message.search', params);
  return [...result.hits];
}

export async function queueAction(conversation: string, action: QueueAction): Promise<void> {
  const before = state.chats[conversation]?.queue ?? [];
  const optimistic = applyQueueAction(before, action);
  updateChat(conversation, (chat) => ({ ...chat, queue: optimistic }));
  if (DEMO) return;
  try {
    const c = getClient();
    switch (action.kind) {
      case 'edit': {
        const item = await c.request('conversation.queue.edit', {
          conversation,
          turn: action.turn,
          text: action.text,
          key: newId('k'),
        });
        updateChat(conversation, (chat) => ({
          ...chat,
          queue: chat.queue.map((row) => (row.turn === item.turn ? item : row)),
        }));
        return;
      }
      case 'remove':
        await c.request('conversation.queue.remove', { conversation, turn: action.turn, key: newId('k') });
        return;
      case 'move': {
        const result = await c.request('conversation.queue.move', {
          conversation,
          turn: action.turn,
          index: action.index,
          key: newId('k'),
        });
        updateChat(conversation, (chat) => ({ ...chat, queue: result.items }));
        return;
      }
      case 'send-now':
        await c.request('conversation.queue.sendNow', { conversation, turn: action.turn, key: newId('k') });
        return;
    }
  } catch (error) {
    if (state.chats[conversation]?.queue === optimistic) {
      updateChat(conversation, (chat) => ({ ...chat, queue: before }));
    }
    throw error;
  }
}

export async function retryTurn(conversation: string, turn: string): Promise<void> {
  if (DEMO) return;
  await getClient().request('conversation.retry', { conversation, turn, key: newId('k') });
}

export async function editMessage(conversation: string, message: string, text: string): Promise<void> {
  if (DEMO) {
    updateChat(conversation, (chat) => {
      const target = chat.messages[message];
      if (!target || target.kind !== 'user') return chat;
      const messages: Record<string, Message> = {};
      for (const row of Object.values(chat.messages)) {
        if (row.id === message) messages[row.id] = { ...row, text } as Message;
        else messages[row.id] = row.seq > target.seq ? ({ ...row, replaced: true } as Message) : row;
      }
      return { ...chat, messages, draft: null };
    });
    return;
  }
  await getClient().request('conversation.edit', { conversation, message, text, key: newId('k') });
}

export async function suggestReply(conversation: string, after: number): Promise<ReplySuggestion | null> {
  if (DEMO) {
    return (demoCall('conversation.suggestReply', { conversation, after }) as Result<'conversation.suggestReply'>).suggestion;
  }
  try {
    const result = await getClient().request('conversation.suggestReply', { conversation, after });
    return result.suggestion;
  } catch {
    return null;
  }
}

export async function markSuggestion(suggestion: string, event: SuggestionEvent): Promise<void> {
  if (DEMO) return;
  await getClient().request('conversation.suggestReply.mark', { suggestion, event, key: newId('k') });
}

export async function resetSuggestions(): Promise<void> {
  if (DEMO) return;
  await getClient().request('conversation.suggestReply.reset', { key: newId('k') });
}

export async function loadMessage(conversation: string, messageId: string): Promise<boolean> {
  if (state.chats[conversation]?.messages[messageId]) return true;
  if (!state.chats[conversation]) await openChat(conversation);
  if (state.chats[conversation]?.messages[messageId]) return true;
  if (DEMO) return false;
  let before = Infinity;
  while (true) {
    const chat = state.chats[conversation];
    const c = client;
    if (!chat || !chat.more || !c?.connected) return false;
    const oldest = Object.values(chat.messages).reduce<number | null>(
      (min, message) => (min === null || message.seq < min ? message.seq : min),
      null,
    );
    if (oldest === null || oldest >= before) return false;
    before = oldest;
    const result = await c.request('conversation.read', { conversation, before, limit: 150 });
    if (client !== c) return false;
    restorePageReactions(result);
    updateChat(conversation, (current) => {
      const messages = { ...current.messages };
      for (const row of result.messages) if (!messages[row.id]) messages[row.id] = row;
      return { ...current, messages, more: result.more };
    });
    if (state.chats[conversation]?.messages[messageId]) return true;
  }
}

export type TeamRuleKind = 'memory' | 'routing';

function patchMessage(id: string, patch: (message: Message) => Message): void {
  set((s) => {
    let changed = false;
    const chats = { ...s.chats };
    for (const [conversation, chat] of Object.entries(chats)) {
      const current = chat.messages[id];
      if (!current) continue;
      const next = patch(current);
      if (next === current) continue;
      chats[conversation] = { ...chat, messages: { ...chat.messages, [id]: next } };
      changed = true;
    }
    return changed ? { ...s, chats } : s;
  });
}

function restorePageReactions(page: Result<'conversation.read'>): void {
  if (!page.reactions) return;
  reactionActors = restoreReactionPage(reactionActors, page.messages, page.reactions);
  set((s) => {
    const reactions = { ...s.reactions };
    for (const { id } of page.messages) {
      const views = reactionViews(reactionActors[id]);
      if (views.length) reactions[id] = views;
      else delete reactions[id];
    }
    return { ...s, reactions };
  });
}

function applyReactionFrame(data: {
  readonly message: string;
  readonly emoji: string;
  readonly bot: string | null;
  readonly removed: boolean;
}): void {
  const next = applyReactionEvent(reactionActors, data);
  if (next === reactionActors) return;
  reactionActors = next;
  const views = reactionViews(next[data.message]);
  set((s) => {
    const reactions = { ...s.reactions };
    if (views.length === 0) delete reactions[data.message];
    else reactions[data.message] = views;
    return { ...s, reactions };
  });
}

export async function toggleMessageReaction(messageId: string, emoji: string): Promise<void> {
  const current = state.reactions[messageId] ?? [];
  const { views, remove } = toggleReactionView(current, emoji);
  const wasMine = current.some((view) => view.emoji === emoji && view.mine);
  set((s) => {
    const reactions = { ...s.reactions };
    if (views.length === 0) delete reactions[messageId];
    else reactions[messageId] = views;
    return { ...s, reactions };
  });
  reactionActors = applyReactionEvent(reactionActors, {
    message: messageId,
    emoji,
    bot: null,
    removed: remove,
  });
  if (DEMO) return;
  try {
    await getClient().request('message.react', {
      message: messageId,
      emoji,
      key: newId('k'),
      ...(remove ? { remove: true } : {}),
    });
  } catch (error) {
    reactionActors = applyReactionEvent(reactionActors, {
      message: messageId,
      emoji,
      bot: null,
      removed: !wasMine,
    });
    const restored = reactionViews(reactionActors[messageId]);
    set((s) => {
      const reactions = { ...s.reactions };
      if (restored.length === 0) delete reactions[messageId];
      else reactions[messageId] = restored;
      return { ...s, reactions };
    });
    throw error;
  }
}

export async function undoTeamRule(kind: TeamRuleKind, message: Message): Promise<void> {
  if (message.kind !== 'event') return;
  if (kind === 'memory') {
    const event = message.teamMemory;
    if (!event) return;
    if (!DEMO) {
      await getClient().request('team.memory.change', {
        op: 'undo',
        team: event.team,
        key: newId('k'),
        message: message.id,
      });
    }
  } else {
    const event = message.teamRouting;
    if (!event) return;
    if (!DEMO) {
      await getClient().request('team.routing.change', {
        op: 'undo',
        team: event.team,
        key: newId('k'),
        message: message.id,
      });
    }
  }
  patchMessage(message.id, (current) => {
    if (current.kind !== 'event') return current;
    if (kind === 'memory' && current.teamMemory) {
      return { ...current, teamMemory: { ...current.teamMemory, undone: true } };
    }
    if (kind === 'routing' && current.teamRouting) {
      return { ...current, teamRouting: { ...current.teamRouting, undone: true } };
    }
    return current;
  });
}

function findMessage(id: string): Message | undefined {
  for (const chat of Object.values(state.chats)) {
    const message = chat.messages[id];
    if (message) return message;
  }
  return undefined;
}

function findHandoffRoute(userMessageId: string): HandoffRoute | null {
  for (const chat of Object.values(state.chats)) {
    for (const message of Object.values(chat.messages)) {
      if (message.kind === 'event' && message.route?.message === userMessageId) {
        return message.route;
      }
    }
  }
  return null;
}

function patchHandoffRoute(userMessageId: string, route: HandoffRoute): void {
  set((s) => {
    let changed = false;
    const chats = { ...s.chats };
    for (const [conversation, chat] of Object.entries(chats)) {
      let messages: Record<string, Message> | null = null;
      for (const [id, message] of Object.entries(chat.messages)) {
        if (message.kind !== 'event' || message.route?.message !== userMessageId) continue;
        messages ??= { ...chat.messages };
        messages[id] = { ...message, route };
      }
      if (messages) {
        chats[conversation] = { ...chat, messages };
        changed = true;
      }
    }
    return changed ? { ...s, chats } : s;
  });
}

export async function updateTeam(
  id: string,
  input: { title: string; coordinator: string; members: readonly string[] },
): Promise<Conversation> {
  const title = input.title.trim();
  if (title.length === 0) throw new Error(t('team.nameRequired'));
  const members = normalizeTeamMembers(input.coordinator, input.members);
  if (!members) {
    throw new Error(t('team.keepMembers', { min: TEAM_MIN, max: TEAM_MAX }));
  }
  const current = state.conversations[id];
  if (!current || current.kind !== 'team') throw new Error(t('team.notFound'));
  let next: Conversation;
  if (DEMO) {
    const seatsByBot = new Map((current.seats ?? []).map((seat) => [seat.bot, seat]));
    next = {
      ...current,
      bot: input.coordinator,
      title,
      members: members.map((bot) => ({
        bot,
        role: bot === input.coordinator ? 'leader' : 'member',
      })),
      seats: members.map((bot) => {
        const existing = seatsByBot.get(bot);
        if (existing) return existing;
        const rosterBot = state.bots[bot];
        const model = rosterBot?.chain[0];
        const effort = rosterBot?.effort ?? null;
        return {
          bot,
          conversation: newId('seat'),
          ...(model ? { model } : {}),
          ...(effort ? { effort } : {}),
        };
      }),
    } as Conversation;
  } else {
    next = await getClient().request('team.update', {
      id,
      key: newId('k'),
      title,
      coordinator: input.coordinator,
      members,
    });
  }
  addConversation(next);
  if (state.chats[id]) void openTeamSeats(id);
  return next;
}

export async function rerouteTeamPost(post: string, bot: string): Promise<TeamRoute> {
  let route: TeamRoute;
  if (DEMO) {
    const current = findMessage(post);
    if (!current || current.kind !== 'user' || !current.teamRoute) {
      throw new Error(t('team.notFound'));
    }
    route = reroutedTeamRoute(current.teamRoute, bot, new Date().toISOString());
  } else {
    route = await getClient().request('team.reroute', { post, bot, key: newId('k') });
  }
  patchMessage(post, (current) =>
    current.kind === 'user' && current.teamRoute ? { ...current, teamRoute: route } : current,
  );
  set((s) => {
    const base = s.routeLog.rows.length === 0 && DEMO ? demoRouteLog : s.routeLog.rows;
    const rows = syncRouteLogWithRoute(base, { id: post, kind: 'user', teamRoute: route });
    return rows === s.routeLog.rows ? s : { ...s, routeLog: { ...s.routeLog, rows } };
  });
  return route;
}

export async function loadTeamRouteLog(since?: string): Promise<readonly TeamRouteLogRow[]> {
  set((s) => ({ ...s, routeLog: { ...s.routeLog, loading: true, error: null } }));
  try {
    let rows: readonly TeamRouteLogRow[];
    if (DEMO) {
      const base = state.routeLog.rows.length > 0 ? state.routeLog.rows : demoRouteLog;
      rows = since === undefined ? base : base.filter((row) => row.createdAt >= since);
    } else {
      rows = (await getClient().request('team.routeLog', since === undefined ? {} : { since })).rows;
    }
    set((s) => ({ ...s, routeLog: { rows, loading: false, error: null, loaded: true } }));
    return rows;
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    set((s) => ({
      ...s,
      routeLog: { ...s.routeLog, loading: false, error: message, loaded: true },
    }));
    throw e;
  }
}

export async function answerHandoff(
  message: string,
  choice: HandoffChoice,
): Promise<HandoffRoute> {
  const route = DEMO
    ? (() => {
        const current = findHandoffRoute(message);
        if (!current) throw new Error(t('chat.handoff.missing'));
        return answerHandoffRoute(current, choice);
      })()
    : (await getClient().request('handoff.answer', { message, choice, key: newId('k') })).route;
  patchHandoffRoute(message, route);
  return route;
}

export async function holdHandoff(message: string, hold: boolean): Promise<HandoffRoute> {
  const route = DEMO
    ? (() => {
        const current = findHandoffRoute(message);
        if (!current) throw new Error(t('chat.handoff.missing'));
        return holdHandoffRoute(current, hold, Date.now());
      })()
    : (await getClient().request('handoff.hold', { message, hold, key: newId('k') })).route;
  patchHandoffRoute(message, route);
  return route;
}

export async function undoHandoff(message: string, bot: string): Promise<HandoffRoute> {
  const route = DEMO
    ? (() => {
        const current = findHandoffRoute(message);
        if (!current) throw new Error(t('chat.handoff.missing'));
        return undoHandoffRoute(current, bot);
      })()
    : (await getClient().request('handoff.undo', { message, bot, key: newId('k') })).route;
  patchHandoffRoute(message, route);
  return route;
}

export async function markRead(conversation: string): Promise<void> {
  const conv = state.conversations[conversation];
  if (!conv || conv.unread === 0 || !client?.connected) return;
  try {
    await client.request('conversation.markRead', { conversation, seq: conv.lastSeq });
  } catch {
  }
}

export async function resolveApproval(
  id: string,
  decision: 'allow-once' | 'deny' | 'send' | 'discard',
): Promise<void> {
  const approval = await getClient().request('approval.resolve', { id, decision, key: newId('k') });
  set((s) => ({ ...s, approvals: { ...s.approvals, [approval.id]: approval } }));
}

export async function answerElicitation(
  id: string,
  action: ElicitationAction,
  content?: Record<string, unknown>,
): Promise<ElicitationAnswerResult> {
  const item = state.elicitations[id];
  if (!item || item.state !== 'pending') return { ok: false, reason: 'already-answered' };
  if (!elicitationMethodSupported(state.features, 'elicitation.answer')) {
    return { ok: false, reason: 'unsupported' };
  }
  if (DEMO) {
    try {
      const updated = demoCall(
        'elicitation.answer',
        elicitationAnswerParams(item, action, content),
      ) as Elicitation;
      set((s) => {
        const elicitations = upsertElicitation(s.elicitations, updated, droppedElicitations);
        return elicitations === s.elicitations ? s : { ...s, elicitations };
      });
      return { ok: true, item: updated };
    } catch (error) {
      return classifyElicitationAnswerError(error);
    }
  }
  const result = await sendElicitationAnswer({
    item,
    action,
    ...(content === undefined ? {} : { content }),
    inFlight: elicitationInFlight,
    send: (params) => getClient().request('elicitation.answer', params),
  });
  if (result.ok) {
    set((s) => {
      const elicitations = upsertElicitation(s.elicitations, result.item, droppedElicitations);
      return elicitations === s.elicitations ? s : { ...s, elicitations };
    });
  } else if (result.reason === 'already-answered') {
    droppedElicitations.add(id);
    set((s) => {
      const elicitations = dropElicitation(s.elicitations, id);
      return elicitations === s.elicitations ? s : { ...s, elicitations };
    });
  }
  return result;
}

const eventListeners = new Set<(frame: EventFrame) => void>();

export function onServerEvent(listener: (frame: EventFrame) => void): () => void {
  eventListeners.add(listener);
  return () => {
    eventListeners.delete(listener);
  };
}

function applyEvent(frame: EventFrame): void {
  for (const listener of eventListeners) listener(frame);
  switch (frame.event) {
    case 'bot': {
      const data = frame.data;
      set((s) => {
        const bots = { ...s.bots };
        if (data.change === 'upsert') bots[data.bot.id] = data.bot;
        else delete bots[data.id];
        return { ...s, bots };
      });
      return;
    }
    case 'conversation': {
      const conv = frame.data;
      set((s) => ({ ...s, conversations: { ...s.conversations, [conv.id]: conv } }));
      return;
    }
    case 'read': {
      const { conversation, readSeq, unread } = frame.data;
      set((s) => {
        const conv = s.conversations[conversation];
        if (!conv) return s;
        return { ...s, conversations: { ...s.conversations, [conversation]: { ...conv, readSeq, unread } } };
      });
      return;
    }
    case 'message': {
      const row = frame.data;
      updateChat(row.conversation, (chat) => ({
        ...chat,
        messages: { ...chat.messages, [row.id]: row },
        draft: chat.draft?.message === row.id ? null : chat.draft,
      }));
      if (row.kind === 'user' && row.teamRoute) {
        set((s) => {
          if (s.routeLog.rows.length === 0) return s;
          const rows = syncRouteLogWithRoute(s.routeLog.rows, row);
          return rows === s.routeLog.rows ? s : { ...s, routeLog: { ...s.routeLog, rows } };
        });
      }
      return;
    }
    case 'team.classifying': {
      const data = frame.data;
      set((s) => {
        const classifying = applyTeamClassifying(s.classifying, data);
        return classifying === s.classifying ? s : { ...s, classifying };
      });
      return;
    }
    case 'message.delta': {
      const { conversation, turn, message, text } = frame.data;
      updateChat(conversation, (chat) => {
        const same = chat.draft && chat.draft.turn === turn && chat.draft.message === message;
        return { ...chat, draft: { turn, message, text: same ? chat.draft!.text + text : text } };
      });
      return;
    }
    case 'turn': {
      const turn = frame.data;
      updateChat(turn.conversation, (chat) => {
        const ended = turn.state !== 'running' && turn.state !== 'queued';
        return {
          ...chat,
          turns: { ...chat.turns, [turn.id]: turn },
          draft: ended && chat.draft?.turn === turn.id ? null : chat.draft,
        };
      });
      return;
    }
    case 'conversation.queue': {
      const { conversation, items } = frame.data;
      updateChat(conversation, (chat) => ({ ...chat, queue: items }));
      return;
    }
    case 'prefs': {
      const data = frame.data;
      if (data.change === 'pins') set((s) => ({ ...s, pins: data.pins }));
      else if (data.change === 'hidden') set((s) => ({ ...s, hidden: data.hidden }));
      return;
    }
    case 'approval': {
      const approval = frame.data;
      set((s) => ({ ...s, approvals: { ...s.approvals, [approval.id]: approval } }));
      return;
    }
    case 'elicitation': {
      if (
        state.features !== undefined &&
        !elicitationMethodSupported(state.features, 'elicitation.list')
      ) {
        return;
      }
      const item = frame.data;
      set((s) => {
        const elicitations = upsertElicitation(s.elicitations, item, droppedElicitations);
        return elicitations === s.elicitations ? s : { ...s, elicitations };
      });
      return;
    }
    case 'reaction': {
      applyReactionFrame(frame.data);
      return;
    }
    case 'worker': {
      const worker = frame.data;
      set((s) => {
        const workers = upsertWorker(s.workers, worker);
        return workers === s.workers ? s : { ...s, workers };
      });
      return;
    }
    default:
      return;
  }
}
