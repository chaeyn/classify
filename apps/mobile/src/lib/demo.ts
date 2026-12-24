import { HANDOFF_SECONDS_DEFAULT, type Approval, type Bot, type Choice, type Conversation, type Message, type QueuedItem, type TeamRouteLogRow } from '../protocol';
import { encodeBase64 } from './base64';

export const DEMO = process.env.EXPO_PUBLIC_DEMO === '1';

const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();

function bot(id: string, name: string, avatar: string, color: string): Bot {
  return {
    id, name, appearance: { avatar, color }, orchestrator: id === 'chief', chain: [{ account: 'acc-claude', model: id === 'chief' ? 'claude-opus-5-5' : 'claude-sonnet-5-5' }], effort: null, permission: null,
    allowlist: [], device: null, createdAt: ago(10_000),
  } as unknown as Bot;
}

export const demoBots: Bot[] = [
  bot('chief', '비서실장', 'cloud', '#353438'),
  bot('research', '리서치', 'teardrop', '#9AF6BE'),
  bot('dev', '개발', 'cluster', '#9AF6BE'),
  bot('ops', '운영', 'square', '#C7A7F5'),
  bot('design', '디자인', 'gem', '#FEE176'),
];

function conv(id: string, botId: string, kind: Conversation['kind'], preview: string, min: number, unread = 0, extra: Partial<Conversation> = {}): Conversation {
  return {
    id, bot: botId, kind, title: null, model: null, effort: null, permission: null, lastSeq: 20, readSeq: 20 - unread, unread,
    lastAt: ago(min), preview, ...extra,
  } as Conversation;
}

export const demoPins = ['chief', 'research'];

export const demoConversations: Conversation[] = [
  conv('c-chief', 'chief', 'main', 'Dana에게 보낼 메일이 승인을 기다리고 있어요.', 3, 2),
  conv('c-research', 'research', 'main', '요약을 노트에 넣었어요: 물류 경쟁사 3곳 비교', 42),
  conv('c-dev', 'dev', 'main', 'Worker 3개 · 결제 테스트 불안정 원인 찾는 중', 90, 1),
  conv('c-ops', 'ops', 'main', '야간 백업이 03:12에 끝났어요.', 600),
  conv('c-design', 'design', 'main', '새 가격 페이지 시안은 요금제가 세 개예요.', 1500),
  conv('c-team', 'chief', 'team', '', 20, 0, {
    title: '런칭 주간',
    members: [{ bot: 'chief', role: 'leader' }, { bot: 'research', role: 'member' }, { bot: 'design', role: 'member' }],
    seats: [
      { bot: 'chief', conversation: 'c-team-seat-chief', model: { account: 'acc-claude', model: 'claude-opus-5-5' }, effort: 'high' },
      { bot: 'research', conversation: 'c-team-seat-research', model: { account: 'acc-claude', model: 'claude-sonnet-5-5' } },
      { bot: 'design', conversation: 'c-team-seat-design' },
    ],
  } as Partial<Conversation>),
  conv('c-quick', 'research', 'quick', '오늘 환율 기준으로 계산하면 약 41만 원이에요.', 130),
];

let seq = 0;
function msg(kind: 'user' | 'assistant', text: string, min: number): Message {
  seq += 1;
  const base = { id: `m${seq}`, conversation: 'c-chief', seq, turn: null, createdAt: ago(min), replaced: false, text, attachments: [] };
  return (kind === 'user' ? { kind, ...base } : { kind, ...base, post: 'reply', model: null }) as unknown as Message;
}

function choiceMsg(
  question: string,
  options: Choice['options'],
  min: number,
  answer?: Choice['answer'],
): Message {
  const card: Choice = { question, options, ...(answer ? { answer } : {}) };
  const text = [
    card.question,
    '',
    ...card.options.map((option) =>
      option.description === undefined
        ? `${option.key}. ${option.label}`
        : `${option.key}. ${option.label} — ${option.description}`,
    ),
  ].join('\n');
  return { ...msg('assistant', text, min), choice: card } as unknown as Message;
}

const demoTeamPost = {
  ...msg('user', '런칭 공지 문구는 누가 다듬을까요?', 2),
  teamRoute: {
    backend: 'leader',
    roles: [
      { bot: 'design', role: 'answer' },
      { bot: 'research', role: 'read' },
      { bot: 'chief', role: 'read' },
    ],
    done: [],
  },
} as unknown as Message;

export const demoMessages: Message[] = [
  msg('user', '오늘 일정 정리해 줘', 180),
  msg('assistant', '## 오늘 일정\n\n회의가 **두 개** 있어요.\n\n1. 10:00 주간 스탠드업\n2. 15:30 디자인 리뷰 — *시안 3개* 검토\n\n| 시간 | 일정 | 장소 |\n|---|---|---|\n| 10:00 | 스탠드업 | 회의실 A |\n| 15:30 | 디자인 리뷰 | 온라인 |\n\n> 오후 1시~3시는 비어 있어서 집중 작업하기 좋아요.\n\n- [x] 보고서 초안\n- [ ] 메일 답장\n\n- 서버가 active입니다. 서버 안과 집 내부 주소 모두 HTTP 200으로 응답합니다.\n\n백업은 `classify backup status` 로 확인할 수 있어요.\n\n```bash\nclassify backup schedule --folder ~/Backups --at 03:00\n```\n\n자세한 건 [설치 문서](https://classify.chaeyn.com)를 보세요.', 179),
  msg('user', 'Dana한테 3분기 보고서 요약 붙여서 보내 줘', 6),
  { ...msg('assistant', '', 5), kind: 'step', tool: 'shell', status: 'done', summary: 'classify status', narration: null } as unknown as Message,
  { ...msg('assistant', '', 5), kind: 'step', tool: 'shell', status: 'failed', summary: "python: can't open file '/app/bot.py': [Errno 13] Permission denied", narration: null } as unknown as Message,
  { ...msg('assistant', '', 5), kind: 'step', tool: 'gmail.draft', status: 'done', summary: '초안 작성', narration: null } as unknown as Message,
  msg('assistant', 'Dana에게 보낼 메일 초안을 두 파일 첨부해서 만들었어요. 보내기 전에 확인해 주세요.', 5),
  msg('user', '런칭 공지랑 발표 자료 정리도 도와줘', 4),
  choiceMsg(
    '발표 자료는 몇 장으로 줄일까요?',
    [
      { key: 'A', label: '10장', description: '핵심 수치만 남겨요' },
      { key: 'B', label: '15장', description: '근거 표를 함께 넣어요' },
      { key: 'C', label: '20장', description: '부록까지 정리해요' },
    ],
    4,
    { by: 'text' },
  ),
  msg('user', '10장으로 줄이고 반응을 보자', 3),
  choiceMsg(
    '런칭 공지를 어디에 올릴까요?',
    [
      { key: 'A', label: '노션 팀 위키', description: '팀 전체가 읽어요' },
      { key: 'B', label: '슬랙 공지 채널', description: '런칭 당일 한 번 더 알려요' },
      { key: 'C', label: '이메일 요약', description: '구독자에게만 보내요' },
    ],
    3,
  ),
  demoTeamPost,
];

const demoHandoffMessage = msg('user', '시장 조사 자료 좀 정리해 줘', 1);
export const demoMessagesWithRoute: Message[] = [
  ...demoMessages,
  demoHandoffMessage,
  {
    ...msg('assistant', '', 1),
    kind: 'event',
    type: 'handoff-route',
    text: 'This fits Research better: market research belongs to Research.',
    route: {
      message: demoHandoffMessage.id,
      mode: 'ask',
      parts: [
        {
          bot: 'research',
          name: 'Research',
          topic: 'market research notes',
          reason: 'market research belongs to Research',
          state: 'offered',
        },
      ],
      recommendation: 'hand',
      seconds: 30,
    },
  } as unknown as Message,
];

export const demoRouteLog: TeamRouteLogRow[] = [
  {
    id: 'route-log-demo-1',
    post: demoTeamPost.id,
    conversation: 'c-team',
    createdAt: ago(4),
    updatedAt: ago(3),
    context: {
      post: '런칭 공지 문구는 누가 다듬을까요?',
      leader: 'chief',
      members: [
        { id: 'chief', name: '비서실장', scope: 'Role: coordinator.' },
        { id: 'research', name: '리서치', scope: 'Role: research.' },
        { id: 'design', name: '디자인', scope: 'Role: design.' },
      ],
      named: [],
      quotedAuthor: null,
      recent: [],
    },
    attempts: [
      {
        backend: 'leader',
        model: 'claude-opus-5-5',
        response: { answer: 'design' },
        latencyMs: 420,
        outcome: 'used',
        at: ago(4),
      },
    ],
    backend: 'leader',
    roles: [
      { bot: 'design', role: 'answer' },
      { bot: 'research', role: 'read' },
      { bot: 'chief', role: 'read' },
    ],
    corrections: [],
  },
];

let researchSeq = 0;
function researchMsg(kind: 'user' | 'assistant', text: string, min: number): Message {
  researchSeq += 1;
  const base = { id: `mr${researchSeq}`, conversation: 'c-research', seq: researchSeq, turn: null, createdAt: ago(min), replaced: false, text, attachments: [] };
  return (kind === 'user' ? { kind, ...base } : { kind, ...base, post: 'reply', model: null }) as unknown as Message;
}

export const demoResearchMessages: Message[] = [
  researchMsg('user', '물류 경쟁사 세 곳을 비교해 줘', 48),
  researchMsg('assistant', '물류 경쟁사 세 곳을 비교해 정리했어요. 원가와 리드타임은 A사가 낫고, 응답 속도는 B사가 빨라요.', 42),
];

export const demoQueue: QueuedItem[] = [
  {
    turn: 't-demo-queue',
    message: 'm-demo-queue',
    text: '런칭 공지 문구도 다듬어 줘',
    attachments: [],
    createdAt: ago(1),
    editedAt: null,
    position: 0,
  } as QueuedItem,
];

export const demoApprovals: Approval[] = [
  {
    kind: 'draft', id: 'a1', bot: 'chief', conversation: 'c-chief', tool: 'send_message', summary: '메일 보내기',
    detail: '', createdAt: ago(5), expiresAt: new Date(Date.now() + 20 * 60_000).toISOString(), state: 'pending',
    decidedBy: null, decidedAt: null,
    preview: {
      form: 'mapped', address: 'gmail/work', to: 'dana.lee@example.com', subject: '3분기 보고서와 요약',
      body: 'Dana님,\n\n3분기 보고서와 한 장짜리 요약을 보내드립니다. 매출은 전 분기보다 12% 늘었고, 남은 위험 세 가지는 2쪽에 정리했습니다.\n\n감사합니다.',
      attachments: ['q3-report.pdf', 'q3-summary.md'],
    },
  } as unknown as Approval,
];

function demoModel(id: string, label: string | null, efforts: string[]) {
  return { id, label, efforts, contextWindow: 200_000, images: true };
}

const demoNow = () => new Date().toISOString();
let demoSettings: Record<string, unknown> = {
  permission: 'guarded',
  effort: null,
  device: null,
  folder: null,
  resume: true,
  soulApply: 'approve',
  handoff: { default: 'ask', afterSeconds: HANDOFF_SECONDS_DEFAULT },
};
let demoDevices = [
  { kind: 'primary', id: 'dev-server', name: 'home-server', pairedAt: ago(90_000), lastSeenAt: ago(0), revoked: false, state: 'online', version: '0.42.0' },
  { kind: 'client', id: 'demo', name: 'Test iPhone', pairedAt: ago(3000), lastSeenAt: ago(0), revoked: false, state: 'online' },
  { kind: 'client', id: 'dev-mac', name: 'MacBook Pro', pairedAt: ago(40_000), lastSeenAt: ago(25), revoked: false, state: 'online', version: '0.42.0' },
  { kind: 'joined', id: 'dev-pc', name: 'Studio PC', pairedAt: ago(20_000), lastSeenAt: ago(3000), revoked: false, state: 'offline' },
];

let demoTtsPiece: string | null = null;

function ttsPiece(): string {
  if (demoTtsPiece === null) {
    const rate = 24_000;
    const count = Math.floor(rate * 0.25);
    const pcm = new Uint8Array(count * 2);
    const view = new DataView(pcm.buffer);
    for (let index = 0; index < count; index += 1) {
      const sample = Math.sin((index / rate) * 2 * Math.PI * 440) * 0.15;
      view.setInt16(index * 2, Math.round(sample * 0x7fff), true);
    }
    demoTtsPiece = encodeBase64(pcm);
  }
  return demoTtsPiece;
}

export function demoCall(method: string, params: unknown): unknown {
  const p = (params ?? {}) as Record<string, unknown>;
  switch (method) {
    case 'settings.get':
      return demoSettings;
    case 'settings.update': {
      const { key: _key, handoff, confirm: _confirm, ...rest } = p;
      demoSettings = { ...demoSettings, ...rest };
      if (handoff) demoSettings.handoff = { ...(demoSettings.handoff as object), ...(handoff as object) };
      return demoSettings;
    }
    case 'account.list':
      return {
        accounts: [
          { kind: 'subscription', id: 'acc-claude', label: 'Claude Max', skipUntil: null, error: null, status: 'signed-in', engine: 'claude', identity: 'me@example.com' },
          { kind: 'chatgpt', id: 'acc-gpt', label: 'ChatGPT Plus', skipUntil: null, error: null, status: 'usage-limit-reached', clientId: 'x' },
          { kind: 'api-key', id: 'acc-or', label: 'OpenRouter', skipUntil: null, error: null, status: 'ok', provider: 'openrouter', baseUrl: null },
        ],
      };
    case 'model.list':
      return {
        accounts: [
          { state: 'fresh', account: 'acc-claude', builtIn: true, fetchedAt: ago(30), models: [
            demoModel('claude-opus-5-5', 'Claude Opus 5.5', ['low', 'medium', 'high', 'max']),
            demoModel('claude-sonnet-5-5', 'Claude Sonnet 5.5', ['low', 'medium', 'high']),
            demoModel('claude-haiku-5-5', 'Claude Haiku 5.5', []),
          ] },
          { state: 'stale', account: 'acc-gpt', builtIn: false, fetchedAt: ago(3000), reason: 'offline', models: [
            demoModel('gpt-6', 'GPT-6', ['minimal', 'low', 'medium', 'high']),
            demoModel('gpt-6-mini', 'GPT-6 mini', ['low', 'medium', 'high']),
          ] },
          { state: 'fresh', account: 'acc-or', builtIn: false, fetchedAt: ago(10), models: Array.from({ length: 40 }, (_, i) => demoModel(`vendor/model-${i + 1}`, null, [])) },
        ],
      };
    case 'model.refresh':
      return {};
    case 'usage.list':
      return {
        checkedAt: demoNow(),
        agents: [
          {
            agent: 'claude', device: 'home-server', plan: 'Max 20x', unknown: null, checkedAt: ago(2),
            limits: [
              { name: '5시간', usedPercent: 34, resetsAt: new Date(Date.now() + 2 * 3_600_000).toISOString(), window: 300 },
              { name: '주간', usedPercent: 71, resetsAt: new Date(Date.now() + 3 * 86_400_000).toISOString(), window: 10_080 },
            ],
          },
          {
            agent: 'codex', device: 'home-server', plan: 'Plus', unknown: null, checkedAt: ago(5),
            limits: [{ name: '5시간', usedPercent: 100, resetsAt: new Date(Date.now() + 40 * 60_000).toISOString(), window: 300 }],
          },
        ],
      };
    case 'websearch.get':
      return {
        providers: [
          { provider: 'exa', ready: true, month: 412, today: 18, free: 1000, dailyCap: null, last4: 'a91c' },
          { provider: 'brave', ready: false, month: 0, today: 0, free: null, dailyCap: null },
          { provider: 'searxng', ready: true, month: 77, today: 3, free: null, dailyCap: null, baseUrl: 'http://localhost:8888' },
        ],
      };
    case 'typesafe.get':
      return { status: 'set', last4: '7f2e', checkedAt: ago(60) };
    case 'voice.status':
      return {
        stt: [{ engine: 'whisper', backend: 'mlx', remote: false, ready: true, reason: null }],
        tts: [{ engine: 'canora-korean', backend: 'builtin', remote: false, ready: true, reason: null }],
        gpuServer: 'http://gpu.local:9000',
        api: { configured: true, enabled: false, last4: '9k2a' },
      };
    case 'voice.stt.open':
      return { session: 'demo-stt' };
    case 'voice.stt.push':
      return {};
    case 'voice.stt.close':
      return { text: 'Summarize today’s schedule.', engine: 'whisper' };
    case 'voice.stt.cancel':
      return {};
    case 'voice.tts.open': {
      if (typeof p.text !== 'string' || !/[\p{L}\p{N}]/u.test(p.text)) {
        throw Object.assign(new Error('nothing in the text can be spoken'), { code: 'invalid_params' });
      }
      return { session: 'demo-tts' };
    }
    case 'voice.tts.read':
      return { audio: ttsPiece(), rate: 24_000, done: true };
    case 'voice.tts.cancel':
      return {};
    case 'device.list':
      return { devices: demoDevices };
    case 'device.rename': {
      demoDevices = demoDevices.map((d) => (d.id === p.id ? { ...d, name: String(p.name) } : d));
      return demoDevices.find((d) => d.id === p.id);
    }
    case 'device.revoke':
      demoDevices = demoDevices.filter((d) => d.id !== p.id);
      return {};
    case 'bot.soul.get':
      return {
        text: '', extra: '', bytes: 820, cap: 4096,
        sections: {
          role: '테스트 사용자의 비서실장. 다른 봇들에게 일을 나누고 결과를 모아 보고한다.',
          'in-scope': '메일 초안, 일정 정리, 팀 봇 조율',
          'out-of-scope': '결제, 계정 비밀번호 변경',
          'ongoing-work': '3분기 보고서 마무리',
          'how-i-work': '먼저 묻고, 짧게 보고한다.',
          outputs: 'notes/briefings/',
        },
      };
    case 'routine.list':
      return {
        routines: [
          { id: 'r1', bot: p.bot ?? 'chief', name: '아침 브리핑', prompt: '오늘 일정과 메일 요약', enabled: true, lastRunAt: ago(300), nextRunAt: new Date(Date.now() + 15 * 3_600_000).toISOString(),
            schedule: { kind: 'weekly', days: [1, 2, 3, 4, 5], times: ['08:30'], tz: 'Asia/Seoul' }, lastRun: { at: ago(300), result: 'ok' } },
          { id: 'r2', bot: p.bot ?? 'chief', name: '받은편지함 정리', prompt: '중요 메일만 골라 알려줘', enabled: false, lastRunAt: null, nextRunAt: null,
            schedule: { kind: 'every', minutes: 120 } },
        ],
      };
    case 'routine.update':
      return { id: p.id, enabled: p.enabled };
    case 'routine.run':
      return { id: 'run1', routine: p.id, status: 'running', card: null, startedAt: demoNow(), endedAt: null };
    case 'bot.files.list':
      return {
        files: [
          { path: 'notes/q3-summary.md', size: 2380, modifiedAt: ago(40) },
          { path: 'notes/briefings/2026-12-08.md', size: 1210, modifiedAt: ago(300) },
          { path: 'drafts/dana-mail.txt', size: 640, modifiedAt: ago(5) },
        ],
      };
    case 'bot.files.read':
      return { path: p.path, modifiedAt: ago(40), text: '# 3분기 요약\n\n- 매출 **12%** 증가\n- 남은 위험 세 가지\n  1. 공급망\n  2. 환율\n  3. 채용\n\n> 자세한 내용은 보고서 2쪽 참고.' };
    case 'bot.templates':
      return {
        templates: [
          { id: 'researcher', name: 'Researcher', role: 'Research', description: 'Finds sources, compares them, and writes short summaries.', instructions: '', starter: 'What should I look into?' },
          { id: 'writer', name: 'Writer', role: 'Writing', description: 'Drafts mail, posts, and documents in your voice.', instructions: '', starter: 'What should I write?' },
          { id: 'developer', name: 'Developer', role: 'Engineering', description: 'Reads code, fixes bugs, and runs tests on your computers.', instructions: '', starter: 'Which repo are we working in?' },
        ],
      };
    case 'team.memory.change':
      return { rules: [], tokens: 0, cap: 600, message: p.message ?? 'msg-team-memory' };
    case 'team.routing.change':
      return { rules: [], tokens: 0, cap: 600, max: 20, message: p.message ?? 'msg-team-routing' };
    case 'prefs.hidden.set':
      return { hidden: p.hidden ?? [] };
    case 'conversation.queue.list':
      return { items: p.conversation === 'c-chief' ? demoQueue : [] };
    case 'conversation.suggestReply': {
      const source = p.conversation === 'c-research' ? demoResearchMessages : demoMessages;
      const last = source[source.length - 1];
      if (last === undefined || p.after !== last.seq) return { suggestion: null };
      return {
        suggestion: {
          id: 'demo-suggestion',
          after: last.seq,
          text: p.conversation === 'c-research' ? '그렇게 정리해서 노트에 저장해 줘' : '슬랙 공지 채널로 올려 줘',
          cuts: [10, 16],
          kind: p.conversation === 'c-research' ? 'instruction' : 'choice',
        },
      };
    }
    case 'conversation.suggestReply.mark':
    case 'conversation.suggestReply.reset':
      return {};
    case 'message.search': {
      const query = typeof p.query === 'string' ? p.query.trim().toLowerCase() : '';
      if (query === '') return { hits: [] };
      const limit = typeof p.limit === 'number' ? p.limit : 20;
      const sources: { conversation: string; bot: string; messages: Message[] }[] = [
        { conversation: 'c-chief', bot: 'chief', messages: demoMessages },
        { conversation: 'c-research', bot: 'research', messages: demoResearchMessages },
      ];
      const hits = sources.flatMap(({ conversation, bot, messages }) =>
        messages.flatMap((message) => {
          const text = 'text' in message && typeof message.text === 'string' ? message.text : '';
          const at = text.toLowerCase().indexOf(query);
          if (at < 0) return [];
          const start = Math.max(0, at - 24);
          const end = Math.min(text.length, at + query.length + 24);
          const before = text.slice(start, at).replace(/\s+/g, ' ');
          const match = text.slice(at, at + query.length).replace(/\s+/g, ' ');
          const after = text.slice(at + query.length, end).replace(/\s+/g, ' ');
          const snippet = `${start > 0 ? '…' : ''}${before}«${match}»${after}${end < text.length ? '…' : ''}`;
          return [{ message: message.id, conversation, bot, seq: message.seq, createdAt: message.createdAt, snippet }];
        }),
      );
      return { hits: hits.slice(0, limit) };
    }
    case 'connector.list':
      return {
        connectors: [
          { id: 'gmail', title: 'Gmail', enabled: true, connections: [{ id: 'c1', state: 'connected', label: 'work' }, { id: 'c2', state: 'needs_auth', label: 'personal' }] },
          { id: 'github', title: 'GitHub', enabled: true, connections: [{ id: 'c3', state: 'connected', label: 'main' }] },
          { id: 'notion', title: 'Notion', enabled: false, connections: [] },
        ],
      };
    default:
      return {};
  }
}
