/// <reference types="node" />
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { Conversation, Message } from '../protocol';
import type { VoiceCallEvent, VoiceCallState } from './voiceCall.ts';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (!context.parentURL || !specifier.startsWith('.')) return nextResolve(specifier, context);
    const base = path.resolve(path.dirname(fileURLToPath(context.parentURL)), specifier);
    if (specifier.endsWith('.js')) {
      const candidate = `${base.slice(0, -3)}.ts`;
      if (existsSync(candidate)) return nextResolve(pathToFileURL(candidate).href, context);
      return nextResolve(specifier, context);
    }
    if (existsSync(`${base}.ts`)) return nextResolve(pathToFileURL(`${base}.ts`).href, context);
    const index = path.join(base, 'index.ts');
    if (existsSync(index)) return nextResolve(pathToFileURL(index).href, context);
    return nextResolve(specifier, context);
  },
});

const {
  applyVoiceCallTranscript,
  buildVoiceCallRecap,
  dedupeVoiceCallRecaps,
  EMPTY_VOICE_CALL_TRANSCRIPT,
  formatVoiceCallElapsed,
  mapVoiceCallServerFrame,
  voiceCallAvailable,
  voiceCallBarLabelText,
  voiceCallCardLabelText,
  voiceCallElapsedMs,
  voiceCallFailureFromErrorCode,
  voiceCallFailureText,
  voiceCallFallbackText,
  voiceCallLeaderBotId,
  voiceCallPhaseText,
  voiceCallRecapAssistantName,
  voiceCallRecapFromStored,
  voiceCallRecapOfMessage,
  voiceCallRecapTeamOf,
  voiceCallRecapTitle,
  voiceCallReducer,
  voiceCallSocketUrl,
  voiceCallStartAvailable,
  voiceCallTeamAvailable,
  voiceCallTeamChipText,
  voiceCallTeamContextText,
  voiceCallTeamName,
  voiceCallTranscriptEntries,
  voiceCallView,
  voiceCallWaitingText,
  VOICE_CALL_IDLE,
} = await import('./voiceCall.ts');

function apply(state: VoiceCallState, ...events: VoiceCallEvent[]): VoiceCallState {
  return events.reduce((current, event) => voiceCallReducer(current, event), state);
}

function thinkingCall(): VoiceCallState {
  const started = apply(
    VOICE_CALL_IDLE,
    { type: 'start', at: 1_000 },
    { type: 'started', run: 1 },
    { type: 'utterance', run: 1, turn: 1 },
  );
  return apply(started, { type: 'end-of-speech', run: 1, turn: 1 });
}

test('voiceCallAvailable gates on a connected server that lists voice-call', () => {
  assert.equal(voiceCallAvailable(true, ['voice-call']), true);
  assert.equal(voiceCallAvailable(true, ['other', 'voice-call']), true);
  assert.equal(voiceCallAvailable(false, ['voice-call']), false);
  assert.equal(voiceCallAvailable(true, ['other']), false);
  assert.equal(voiceCallAvailable(true, []), false);
  assert.equal(voiceCallAvailable(true, null), false);
  assert.equal(voiceCallAvailable(true, undefined), false);
});

test('voiceCallSocketUrl points at the ticket path on the paired server', () => {
  assert.equal(
    voiceCallSocketUrl('wss://classify.example.com', '/voice/call/abc'),
    'wss://classify.example.com/voice/call/abc',
  );
  assert.equal(
    voiceCallSocketUrl('ws://host.example:4310/ws', '/voice/call/ticket_1'),
    'ws://host.example:4310/voice/call/ticket_1',
  );
  assert.equal(
    voiceCallSocketUrl('https://secure.example', '/voice/call/x'),
    'wss://secure.example/voice/call/x',
  );
  assert.equal(
    voiceCallSocketUrl('http://plain.example', '/voice/call/y'),
    'ws://plain.example/voice/call/y',
  );
});

test('mapVoiceCallServerFrame maps control frames and ignores duplex preparation', () => {
  assert.deepEqual(mapVoiceCallServerFrame({ type: 'ready', call: 'call-1' }), null);
  assert.deepEqual(mapVoiceCallServerFrame({ type: 'prepare', phase: 'loading' }), null);
  assert.deepEqual(mapVoiceCallServerFrame({ type: 'mode', mode: 'default', reason: null }), null);
  assert.deepEqual(
    mapVoiceCallServerFrame({ type: 'state', turn: 2, phase: 'speaking' }),
    { kind: 'phase', turn: 2, phase: 'speaking' },
  );
  assert.deepEqual(
    mapVoiceCallServerFrame({ type: 'transcript', turn: 2, text: 'hello', final: false }),
    { kind: 'transcript', turn: 2, text: 'hello', final: false },
  );
  assert.deepEqual(
    mapVoiceCallServerFrame({ type: 'reply', turn: 2, text: 'hi' }),
    { kind: 'reply', turn: 2, text: 'hi' },
  );
  assert.deepEqual(
    mapVoiceCallServerFrame({ type: 'reply.reset', turn: 2 }),
    { kind: 'reply-reset', turn: 2 },
  );
  assert.deepEqual(
    mapVoiceCallServerFrame({ type: 'speech.start', turn: 2, rate: 24_000 }),
    { kind: 'speech-start', turn: 2, rate: 24_000 },
  );
  assert.deepEqual(
    mapVoiceCallServerFrame({ type: 'speech.end', turn: 2 }),
    { kind: 'speech-end', turn: 2 },
  );
  assert.deepEqual(
    mapVoiceCallServerFrame({
      type: 'turn.done',
      turn: 2,
      waitingFor: null,
      mergedInto: 3,
    }),
    { kind: 'turn-done', turn: 2, waitingFor: null, mergedInto: 3 },
  );
  assert.deepEqual(
    mapVoiceCallServerFrame({
      type: 'error',
      turn: 2,
      code: 'stt_failed',
      message: 'boom',
      fatal: false,
    }),
    {
      kind: 'error',
      turn: 2,
      code: 'stt_failed',
      message: 'boom',
      fatal: false,
    },
  );
  assert.deepEqual(
    mapVoiceCallServerFrame({
      type: 'fallback',
      mode: 'default',
      reason: 'busy',
      message: 'busy',
    }),
    { kind: 'fallback', reason: 'busy', message: 'busy' },
  );
});

test('formatVoiceCallElapsed formats m:ss and clamps invalid durations', () => {
  assert.equal(formatVoiceCallElapsed(0), '0:00');
  assert.equal(formatVoiceCallElapsed(5_999), '0:05');
  assert.equal(formatVoiceCallElapsed(65_000), '1:05');
  assert.equal(formatVoiceCallElapsed(600_000), '10:00');
  assert.equal(formatVoiceCallElapsed(-5_000), '0:00');
});

test('call phases and view active party follow the desktop mapping', () => {
  const starting = apply(VOICE_CALL_IDLE, { type: 'start', at: 1_000 });
  assert.equal(starting.phase, 'starting');
  assert.deepEqual(voiceCallView(starting), {
    kind: 'starting',
    botActive: false,
    userActive: false,
    timerVisible: true,
    messaged: false,
  });
  const listening = apply(starting, { type: 'started', run: 1 });
  assert.equal(listening.phase, 'listening');
  assert.deepEqual(voiceCallView(listening), {
    kind: 'listening',
    botActive: false,
    userActive: true,
    timerVisible: true,
    messaged: false,
  });
  assert.equal(voiceCallElapsedMs(listening, 1_000 + 65_000), 65_000);
  const speaking = apply(
    listening,
    { type: 'utterance', run: 1, turn: 1 },
    { type: 'end-of-speech', run: 1, turn: 1 },
    { type: 'speaking', run: 1, turn: 1 },
  );
  assert.equal(speaking.phase, 'speaking');
  assert.deepEqual(voiceCallView(speaking), {
    kind: 'speaking',
    botActive: true,
    userActive: false,
    timerVisible: true,
    messaged: false,
  });
  const working = apply(
    listening,
    { type: 'utterance', run: 1, turn: 1 },
    { type: 'end-of-speech', run: 1, turn: 1 },
    { type: 'working', run: 1, turn: 1 },
  );
  assert.equal(working.phase, 'working');
  assert.deepEqual(voiceCallView(working), {
    kind: 'working',
    botActive: true,
    userActive: false,
    timerVisible: true,
    messaged: true,
  });
  const muted = apply(listening, { type: 'mute', run: 1, muted: true });
  assert.deepEqual(voiceCallView(muted), {
    kind: 'muted',
    botActive: false,
    userActive: false,
    timerVisible: true,
    messaged: false,
  });
});

test('call reducer assembles partial and final transcript and streamed replies', () => {
  let state = apply(
    VOICE_CALL_IDLE,
    { type: 'start', at: 1_000 },
    { type: 'started', run: 1 },
    { type: 'utterance', run: 1, turn: 1 },
    { type: 'partial', run: 1, turn: 1, text: 'hel' },
  );
  assert.equal(state.partial, 'hel');
  assert.equal(state.phase, 'listening');
  state = apply(state, { type: 'end-of-speech', run: 1, turn: 1 });
  assert.equal(state.phase, 'thinking');
  state = apply(state, { type: 'transcript', run: 1, turn: 1, text: 'hello' });
  assert.equal(state.partial, 'hello');
  assert.equal(state.phase, 'thinking');
  state = apply(
    state,
    { type: 'speaking', run: 1, turn: 1 },
    { type: 'reply', run: 1, turn: 1, text: 'Hi ' },
    { type: 'reply', run: 1, turn: 1, text: 'there' },
  );
  assert.equal(state.replyText, 'Hi there');
  assert.equal(state.phase, 'speaking');
  state = apply(state, { type: 'reply-reset', run: 1, turn: 1 });
  assert.equal(state.replyText, undefined);
  state = apply(
    state,
    { type: 'reply', run: 1, turn: 1, text: 'Hello!' },
    { type: 'reply-done', run: 1, turn: 1, waitingFor: 'approval' },
  );
  assert.equal(state.phase, 'listening');
  assert.equal(state.partial, '');
  assert.equal(state.replyText, undefined);
  assert.equal(state.waitingFor, 'approval');
  assert.equal(voiceCallView(state).userActive, true);
});

test('call reducer handles barge-in, turn errors, fallback, mute, and failure', () => {
  let state = thinkingCall();
  state = apply(state, { type: 'transcript', run: 1, turn: 1, text: 'first' });
  state = apply(state, { type: 'reply', run: 1, turn: 1, text: 'partial reply' });
  assert.equal(state.replyText, 'partial reply');
  const bargeIn = voiceCallReducer(state, { type: 'barge-in', run: 1, turn: 2 });
  assert.equal(bargeIn.phase, 'listening');
  assert.equal(bargeIn.turn, 2);
  assert.equal(bargeIn.partial, '');
  assert.equal(bargeIn.replyText, undefined);
  assert.equal(voiceCallReducer(state, { type: 'barge-in', run: 1, turn: 3 }), state);

  const error = voiceCallReducer(state, {
    type: 'turn-error',
    run: 1,
    turn: 1,
    failure: { kind: 'stt-failed', error: 'bad audio' },
  });
  assert.deepEqual(error.turnError, { kind: 'stt-failed', error: 'bad audio' });

  const fallback = voiceCallReducer(state, {
    type: 'fallback',
    run: 1,
    reason: 'busy',
    message: 'busy',
  });
  assert.deepEqual(fallback.fallback, { reason: 'busy', message: 'busy' });
  assert.equal(fallback.replyText, undefined);

  const muted = apply(state, { type: 'mute', run: 1, muted: true });
  assert.equal(muted.muted, true);
  assert.equal(muted.partial, '');
  assert.equal(voiceCallReducer(muted, { type: 'partial', run: 1, turn: 1, text: 'x' }), muted);
  assert.equal(voiceCallReducer(muted, { type: 'utterance', run: 1, turn: 2 }), muted);

  const failed = voiceCallReducer(state, {
    type: 'failed',
    run: 1,
    failure: { kind: 'disconnected', error: 'gone' },
  });
  assert.equal(failed.phase, 'idle');
  assert.deepEqual(failed.failure, { kind: 'disconnected', error: 'gone' });
  assert.deepEqual(voiceCallView(failed), {
    kind: 'failed',
    botActive: false,
    userActive: false,
    timerVisible: false,
    messaged: false,
  });
  assert.equal(voiceCallElapsedMs(failed, 5_000), 0);
  const cleared = voiceCallReducer(failed, { type: 'end' });
  assert.equal(cleared.failure, null);
  const restarted = apply(failed, { type: 'start', at: 2_000 });
  assert.equal(restarted.phase, 'starting');
  assert.equal(restarted.run, 2);
  assert.equal(restarted.failure, null);
});

test('phase, waiting, error, and fallback text keys match desktop wording', () => {
  assert.deepEqual(voiceCallPhaseText(VOICE_CALL_IDLE), null);
  assert.deepEqual(voiceCallPhaseText({ ...VOICE_CALL_IDLE, phase: 'starting' }), {
    key: 'voice.call.starting',
  });
  assert.deepEqual(voiceCallPhaseText({ ...VOICE_CALL_IDLE, phase: 'listening' }), {
    key: 'voice.call.listening',
  });
  assert.deepEqual(
    voiceCallPhaseText({ ...VOICE_CALL_IDLE, phase: 'listening', muted: true }),
    { key: 'voice.call.muted' },
  );
  assert.deepEqual(voiceCallPhaseText({ ...VOICE_CALL_IDLE, phase: 'thinking' }), {
    key: 'voice.call.thinking',
  });
  assert.deepEqual(voiceCallPhaseText({ ...VOICE_CALL_IDLE, phase: 'speaking' }), {
    key: 'voice.call.speaking',
  });
  assert.deepEqual(voiceCallPhaseText({ ...VOICE_CALL_IDLE, phase: 'working' }), {
    key: 'voice.call.working',
  });
  assert.deepEqual(voiceCallWaitingText('approval'), { key: 'voice.call.waiting.approval' });
  assert.deepEqual(voiceCallWaitingText('choice'), { key: 'voice.call.waiting.choice' });
  assert.deepEqual(voiceCallWaitingText('draft'), { key: 'voice.call.waiting.draft' });
  assert.deepEqual(voiceCallFailureText({ kind: 'microphone' }), { key: 'chat.voice.microphone' });
  assert.deepEqual(voiceCallFailureText({ kind: 'outdated' }), { key: 'chat.voice.outdated' });
  assert.deepEqual(voiceCallFailureText({ kind: 'no-stt' }), { key: 'chat.voice.noEngine' });
  assert.deepEqual(voiceCallFailureText({ kind: 'no-tts' }), { key: 'chat.read.noEngine' });
  assert.deepEqual(voiceCallFailureText({ kind: 'disconnected', error: 'off' }), {
    key: 'voice.call.error.disconnected',
    params: { error: 'off' },
  });
  assert.deepEqual(voiceCallFailureText({ kind: 'stt-failed', error: 'stt' }), {
    key: 'voice.call.error.stt',
    params: { error: 'stt' },
  });
  assert.deepEqual(voiceCallFailureText({ kind: 'tts-failed', error: 'tts' }), {
    key: 'voice.call.error.tts',
    params: { error: 'tts' },
  });
  assert.deepEqual(voiceCallFailureText({ kind: 'send-failed', error: 'send' }), {
    key: 'voice.call.error.send',
    params: { error: 'send' },
  });
  assert.deepEqual(voiceCallFailureText({ kind: 'failed', error: 'zap' }), {
    key: 'voice.call.error.failed',
    params: { error: 'zap' },
  });
  assert.deepEqual(voiceCallFallbackText({ reason: 'busy', message: 'busy' }), {
    key: 'voice.call.fallback.default',
  });
});

test('voiceCallFailureFromErrorCode maps server error codes', () => {
  assert.deepEqual(voiceCallFailureFromErrorCode('no_stt', 'missing'), { kind: 'no-stt' });
  assert.deepEqual(voiceCallFailureFromErrorCode('no_tts', 'missing'), { kind: 'no-tts' });
  assert.deepEqual(voiceCallFailureFromErrorCode('stt_failed', 'bad'), {
    kind: 'stt-failed',
    error: 'bad',
  });
  assert.deepEqual(voiceCallFailureFromErrorCode('tts_failed', 'bad'), {
    kind: 'tts-failed',
    error: 'bad',
  });
  assert.deepEqual(voiceCallFailureFromErrorCode('model_failed', 'bad'), {
    kind: 'failed',
    error: 'bad',
  });
  assert.deepEqual(voiceCallFailureFromErrorCode('failed', 'bad'), {
    kind: 'failed',
    error: 'bad',
  });
});

test('transcript draft assembles final user turns and streamed replies for recap', () => {
  let draft = EMPTY_VOICE_CALL_TRANSCRIPT;
  draft = applyVoiceCallTranscript(
    draft,
    { type: 'transcript', turn: 1, text: 'hel', final: false },
    1_000,
  );
  assert.deepEqual(voiceCallTranscriptEntries(draft), []);
  draft = applyVoiceCallTranscript(
    draft,
    { type: 'transcript', turn: 1, text: 'hello', final: true },
    1_010,
  );
  draft = applyVoiceCallTranscript(draft, { type: 'reply', turn: 1, text: 'Hi ' }, 1_020);
  draft = applyVoiceCallTranscript(draft, { type: 'reply', turn: 1, text: 'there' }, 1_030);
  draft = applyVoiceCallTranscript(draft, { type: 'reply-reset', turn: 1 }, 1_040);
  draft = applyVoiceCallTranscript(draft, { type: 'reply', turn: 1, text: 'Hello!' }, 1_050);
  draft = applyVoiceCallTranscript(draft, { type: 'turn-done', turn: 1 }, 1_100);
  assert.deepEqual(voiceCallTranscriptEntries(draft, 9_999), [
    { role: 'user', text: 'hello', at: 1_010 },
    { role: 'assistant', text: 'Hello!', at: 1_100 },
  ]);

  draft = applyVoiceCallTranscript(
    draft,
    { type: 'transcript', turn: 2, text: 'merged', final: true },
    1_200,
  );
  draft = applyVoiceCallTranscript(draft, { type: 'turn-done', turn: 2, mergedInto: 3 }, 1_300);
  draft = applyVoiceCallTranscript(
    draft,
    { type: 'transcript', turn: 3, text: 'new words', final: true },
    1_400,
  );
  draft = applyVoiceCallTranscript(draft, { type: 'reply', turn: 3, text: 'Answer' }, 1_500);
  assert.deepEqual(voiceCallTranscriptEntries(draft, 2_000), [
    { role: 'user', text: 'hello', at: 1_010 },
    { role: 'assistant', text: 'Hello!', at: 1_100 },
    { role: 'user', text: 'new words', at: 1_400 },
    { role: 'assistant', text: 'Answer', at: 2_000 },
  ]);
  draft = applyVoiceCallTranscript(draft, { type: 'turn-done', turn: 3 }, 1_600);
  assert.equal(voiceCallTranscriptEntries(draft)[3]?.at, 1_600);
});

test('transcript draft drops cancelled partials but keeps committed words', () => {
  let draft = EMPTY_VOICE_CALL_TRANSCRIPT;
  draft = applyVoiceCallTranscript(
    draft,
    { type: 'transcript', turn: 1, text: 'half', final: false },
    100,
  );
  draft = applyVoiceCallTranscript(draft, { type: 'turn-cancelled', turn: 1 }, 110);
  assert.deepEqual(voiceCallTranscriptEntries(draft), []);
  let committed = applyVoiceCallTranscript(
    EMPTY_VOICE_CALL_TRANSCRIPT,
    { type: 'transcript', turn: 2, text: 'kept', final: true },
    200,
  );
  committed = applyVoiceCallTranscript(committed, { type: 'turn-cancelled', turn: 2 }, 210);
  assert.deepEqual(voiceCallTranscriptEntries(committed), [
    { role: 'user', text: 'kept', at: 200 },
  ]);
});

test('recap carries call id, duration, transcript, and title text', () => {
  const transcript = [{ role: 'user' as const, text: 'hello', at: 1_000 }];
  const recap = buildVoiceCallRecap({
    callId: 'call-9',
    startedAt: 1_000,
    endedAt: 66_000,
    transcript,
  });
  assert.deepEqual(recap, { callId: 'call-9', durationMs: 65_000, transcript });
  assert.deepEqual(voiceCallRecapTitle(recap), {
    key: 'voice.call.recap.title',
    params: { duration: '1:05' },
  });
  assert.equal(
    buildVoiceCallRecap({ callId: 'c', startedAt: 10, endedAt: 5, transcript: [] }).durationMs,
    0,
  );
});

test('voiceCallLeaderBotId picks the coordinator for a team and the bot otherwise', () => {
  type RouteConversation = Pick<Conversation, 'kind' | 'bot' | 'members'>;
  const team: RouteConversation = {
    kind: 'team',
    bot: 'coordinator',
    members: [
      { bot: 'researcher', role: 'member' },
      { bot: 'coordinator', role: 'leader' },
    ],
  };
  assert.equal(voiceCallLeaderBotId(team), 'coordinator');
  assert.equal(
    voiceCallLeaderBotId({
      kind: 'team',
      bot: 'fallback-leader',
      members: [{ bot: 'researcher', role: 'member' }],
    }),
    'fallback-leader',
  );
  assert.equal(voiceCallLeaderBotId({ kind: 'main', bot: 'writer' }), 'writer');
  assert.equal(voiceCallLeaderBotId({ kind: 'quick', bot: 'helper' }), 'helper');
});

test('team calls need both voice-call and voice-call-team features', () => {
  assert.equal(voiceCallTeamAvailable(true, ['voice-call', 'voice-call-team']), true);
  assert.equal(voiceCallTeamAvailable(true, ['voice-call']), false);
  assert.equal(voiceCallTeamAvailable(true, ['voice-call-team']), false);
  assert.equal(voiceCallTeamAvailable(false, ['voice-call', 'voice-call-team']), false);
  assert.equal(voiceCallTeamAvailable(true, null), false);
  assert.equal(voiceCallTeamAvailable(true, undefined), false);
  assert.equal(voiceCallTeamAvailable(true, []), false);

  assert.equal(voiceCallStartAvailable('main', true, ['voice-call']), true);
  assert.equal(voiceCallStartAvailable('main', true, ['voice-call', 'voice-call-team']), true);
  assert.equal(voiceCallStartAvailable('team', true, ['voice-call']), false);
  assert.equal(voiceCallStartAvailable('team', true, ['voice-call', 'voice-call-team']), true);
  assert.equal(voiceCallStartAvailable('team', false, ['voice-call', 'voice-call-team']), false);
  assert.equal(voiceCallStartAvailable('team', true, null), false);
  assert.equal(voiceCallStartAvailable('team', true, undefined), false);
  assert.equal(voiceCallStartAvailable('quick', true, ['voice-call', 'voice-call-team']), false);
  assert.equal(voiceCallStartAvailable(null, true, ['voice-call']), false);
});

test('team call labels use the team title and leader bot name', () => {
  type TeamConversation = Pick<Conversation, 'kind' | 'bot' | 'title' | 'members'>;
  const team: TeamConversation = {
    kind: 'team',
    bot: 'coordinator',
    title: ' Launch desk ',
    members: [
      { bot: 'researcher', role: 'member' },
      { bot: 'coordinator', role: 'leader' },
    ],
  };
  assert.equal(voiceCallTeamName(team), 'Launch desk');
  assert.equal(voiceCallTeamName({ kind: 'team', title: null }), '');
  assert.equal(voiceCallTeamName({ kind: 'main', title: 'Chat' }), '');
  assert.equal(voiceCallTeamName(undefined), '');
  const names: Record<string, string> = { coordinator: 'Chief of Staff' };
  assert.deepEqual(
    voiceCallRecapTeamOf(team, (botId) => names[botId]),
    { team: 'Launch desk', leader: 'Chief of Staff' },
  );
  assert.deepEqual(
    voiceCallRecapTeamOf(
      { ...team, title: null },
      (botId) => names[botId],
    ),
    { team: '', leader: 'Chief of Staff' },
  );
  assert.equal(voiceCallRecapTeamOf({ kind: 'main', bot: 'coordinator', title: null }, () => 'x'), undefined);

  assert.deepEqual(voiceCallBarLabelText(''), { key: 'voice.call.barLabel' });
  assert.deepEqual(voiceCallBarLabelText('Launch desk'), {
    key: 'voice.call.inTeamLabel',
    params: { team: 'Launch desk' },
  });
  assert.deepEqual(voiceCallCardLabelText(''), { key: 'voice.call.cardLabel' });
  assert.deepEqual(voiceCallCardLabelText('Launch desk'), {
    key: 'voice.call.inTeamLabel',
    params: { team: 'Launch desk' },
  });
  assert.deepEqual(voiceCallTeamChipText('Launch desk'), {
    key: 'voice.call.teamChip',
    params: { team: 'Launch desk' },
  });
  assert.equal(voiceCallTeamChipText(''), null);
  assert.deepEqual(voiceCallTeamContextText('Chief of Staff', 'Launch desk'), {
    key: 'voice.call.teamContext',
    params: { name: 'Chief of Staff', team: 'Launch desk' },
  });
  assert.equal(voiceCallTeamContextText('Chief of Staff', ' '), null);
  assert.equal(
    voiceCallRecapAssistantName({ team: 'Launch desk', leader: 'Chief of Staff' }),
    'Chief of Staff',
  );
  assert.equal(voiceCallRecapAssistantName(undefined), '');
});

test('stored voiceCall recaps map to the mobile recap model and dedupe local recaps', () => {
  const stored = {
    callId: 'call-team-1',
    startedAt: '2027-01-02T09:00:00.000Z',
    endedAt: '2027-01-02T09:00:18.000Z',
    durationSeconds: 18,
    durationMs: 18_000,
    transcript: [
      { role: 'user' as const, text: 'What is on the launch checklist?', at: 1_000 },
      { role: 'assistant' as const, text: 'The launch note is drafted.' },
    ],
  };
  const recap = {
    callId: 'call-team-1',
    durationMs: 18_000,
    transcript: [
      { role: 'user' as const, text: 'What is on the launch checklist?', at: 1_000 },
      { role: 'assistant' as const, text: 'The launch note is drafted.' },
    ],
  };
  assert.deepEqual(voiceCallRecapFromStored(stored), recap);

  const message: Message = {
    id: 'recap-1',
    conversation: 'team-1',
    seq: 5,
    turn: null,
    createdAt: '2027-01-02T09:00:20.000Z',
    replaced: false,
    kind: 'assistant',
    text: '',
    post: 'reply',
    attachments: [],
    model: null,
    voiceCall: stored,
  };
  assert.deepEqual(voiceCallRecapOfMessage(message), recap);

  const empty: Message = {
    ...message,
    id: 'recap-empty',
    voiceCall: { ...stored, callId: 'call-empty', durationMs: 0, transcript: [] },
  };
  assert.deepEqual(voiceCallRecapOfMessage(empty), {
    callId: 'call-empty',
    durationMs: 0,
    transcript: [],
  });

  const plain: Message = {
    id: 'reply-1',
    conversation: 'team-1',
    seq: 6,
    turn: null,
    createdAt: '2027-01-02T09:00:21.000Z',
    replaced: false,
    kind: 'assistant',
    text: 'hi',
    post: 'reply',
    attachments: [],
    model: null,
  };
  assert.equal(voiceCallRecapOfMessage(plain), null);

  const userMessage: Message = {
    id: 'user-1',
    conversation: 'team-1',
    seq: 7,
    turn: null,
    createdAt: '2027-01-02T09:00:22.000Z',
    replaced: false,
    kind: 'user',
    text: 'hello',
    attachments: [],
  };
  assert.equal(voiceCallRecapOfMessage(userMessage), null);

  const other = { callId: 'call-2', durationMs: 5_000, transcript: [] };
  assert.deepEqual(dedupeVoiceCallRecaps([recap, other], [recap]), [other]);
  assert.deepEqual(dedupeVoiceCallRecaps([recap], []), [recap]);
  assert.deepEqual(dedupeVoiceCallRecaps([], [recap]), []);
});
