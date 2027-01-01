import { HANDOFF_SECONDS_DEFAULT, type Elicitation, type Approval, type Bot, type Choice, type Conversation, type Message, type QueuedItem, type TeamRouteLogRow, type Worker } from '../protocol';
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

function demoWorker(
  extra: Partial<Worker> &
    Pick<Worker, 'id' | 'bot' | 'conversation' | 'kind' | 'title' | 'status' | 'startedAt' | 'updatedAt'>,
): Worker {
  return {
    id: extra.id,
    bot: extra.bot,
    conversation: extra.conversation,
    turn: null,
    kind: extra.kind,
    engine: null,
    prompt: 'Do the demo task.',
    status: extra.status,
    title: extra.title,
    progress: null,
    activity: null,
    stopRequested: false,
    seen: true,
    device: null,
    folder: null,
    placement: null,
    tmux: null,
    transcript: null,
    capabilities: [],
    links: null,
    startedAt: extra.startedAt,
    updatedAt: extra.updatedAt,
    ...extra,
  } as Worker;
}

export const demoWorkers: Worker[] = [
  demoWorker({
    id: 'w-dev-running',
    bot: 'dev',
    conversation: 'c-dev',
    kind: 'local-agent',
    engine: 'claude',
    title: '결제 테스트 불안정 원인 찾기',
    status: 'running',
    activity: 'npm test -- payments',
    progress: '재현 로그를 모으는 중',
    startedAt: ago(6),
    updatedAt: ago(0),
    capabilities: ['steer', 'stop', 'terminal', 'transcript'],
    tmux: 'demo-dev-1',
  }),
  demoWorker({
    id: 'w-research-input',
    bot: 'research',
    conversation: 'c-team-seat-research',
    kind: 'cloud-agent',
    engine: 'codex',
    title: '경쟁사 가격표 정리',
    status: 'needs-input',
    activity: 'Waiting for sign-in',
    progress: '가격표 세 곳을 확인해야 해요',
    startedAt: ago(12),
    updatedAt: ago(1),
    capabilities: ['steer', 'stop', 'rerun'],
  }),
  demoWorker({
    id: 'w-design-waiting',
    bot: 'design',
    conversation: 'c-team-seat-design',
    kind: 'pr',
    title: '가격 페이지 시안 검토',
    status: 'waiting',
    activity: 'Waiting for review',
    startedAt: ago(18),
    updatedAt: ago(3),
    capabilities: ['stop'],
  }),
  demoWorker({
    id: 'w-chief-queued',
    bot: 'chief',
    conversation: 'c-chief',
    kind: 'cloud-agent',
    engine: 'claude',
    title: '3분기 보고서 요약',
    status: 'queued',
    progress: '자료 수집 1/3',
    startedAt: ago(2),
    updatedAt: ago(0),
    capabilities: ['stop', 'rerun'],
  }),
  demoWorker({
    id: 'w-dev-done',
    bot: 'dev',
    conversation: 'c-dev',
    kind: 'terminal',
    title: '린트 오류 정리',
    status: 'done',
    progress: '파일 12개를 정리했어요',
    startedAt: ago(45),
    updatedAt: ago(20),
  }),
  demoWorker({
    id: 'w-ops-failed',
    bot: 'ops',
    conversation: 'c-ops',
    kind: 'ci',
    title: '야간 백업 검사',
    status: 'failed',
    activity: 'exit code 1',
    startedAt: ago(75),
    updatedAt: ago(60),
    capabilities: ['rerun'],
  }),
  demoWorker({
    id: 'w-ops-stale',
    bot: 'ops',
    conversation: 'c-ops',
    kind: 'command',
    title: '로그 회전 점검',
    status: 'stale',
    progress: '업데이트 없음',
    startedAt: ago(100),
    updatedAt: ago(35),
  }),
];

const demoElicitationSchema: Record<string, unknown> = {
  type: 'object',
  properties: {
    confirm: {
      type: 'boolean',
      title: 'Post the reply',
      description: 'Google Drive posts this reply in the comment thread.',
    },
    note: {
      type: 'string',
      title: 'Reply text',
      description: 'Shown under the comment.',
      minLength: 1,
      maxLength: 300,
    },
    visibility: {
      type: 'string',
      title: 'Visibility',
      description: 'Who can see the reply.',
      oneOf: [
        { const: 'everyone', title: 'Everyone in the thread' },
        { const: 'mentioned', title: 'Only mentioned people' },
      ],
    },
    count: {
      type: 'integer',
      title: 'Extra replies',
      description: 'Optional number of follow-up replies.',
      minimum: 1,
      maximum: 5,
    },
  },
  required: ['confirm', 'note', 'visibility'],
};

let demoElicitations: Elicitation[] = [
  {
    id: 'e1',
    bot: 'chief',
    conversation: 'c-chief',
    turn: 'demo-turn',
    step: 'step-reply',
    connectionId: 'drive-work',
    connector: 'drive-mcp',
    label: 'work',
    address: 'drive-mcp/work',
    tool: 'add_comment_reply',
    message: 'Google Drive asks you to confirm this reply.',
    requestedSchema: demoElicitationSchema,
    state: 'pending',
    createdAt: ago(1),
    expiresAt: new Date(Date.now() + 9 * 60_000).toISOString(),
    decidedBy: null,
    decidedAt: null,
  },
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

let demoAccounts: Record<string, unknown>[] = [
  { kind: 'subscription', id: 'acc-claude', label: 'Claude Max', skipUntil: null, error: null, status: 'signed-in', engine: 'claude', identity: 'me@example.com' },
  { kind: 'chatgpt', id: 'acc-gpt', label: 'ChatGPT Plus', skipUntil: null, error: null, status: 'usage-limit-reached', clientId: 'x' },
  { kind: 'api-key', id: 'acc-or', label: 'OpenRouter', skipUntil: null, error: null, status: 'ok', provider: 'openrouter', baseUrl: null },
];
let demoWebSearch: Record<string, unknown>[] = [
  { provider: 'exa', ready: true, month: 412, today: 18, free: 1000, dailyCap: null, last4: 'a91c' },
  { provider: 'brave', ready: false, month: 0, today: 0, free: null, dailyCap: null },
  { provider: 'searxng', ready: true, month: 77, today: 3, free: null, dailyCap: null, baseUrl: 'http://localhost:8888' },
];
let demoTypesafe: Record<string, unknown> = { status: 'set', last4: '7f2e', checkedAt: ago(60) };
let demoVoice: Record<string, unknown> = {
  stt: [{ engine: 'whisper', backend: 'mlx', remote: false, ready: true, reason: null }],
  tts: [{ engine: 'canora-korean', backend: 'builtin', remote: false, ready: true, reason: null }],
  gpuServer: 'http://gpu.local:9000',
  builtin: { phase: 'installed' },
  external: { url: 'http://gpu.local:9000', keySaved: true },
  ttsVoice: 'seoyeon',
  gpu: { available: true, name: 'Demo GPU', state: { phase: 'installed' } },
};
let demoRoutines: Record<string, unknown>[] = [
  { id: 'r1', bot: 'chief', name: '아침 브리핑', prompt: '오늘 일정과 메일 요약', enabled: true, lastRunAt: ago(300), nextRunAt: new Date(Date.now() + 15 * 3_600_000).toISOString(),
    schedule: { kind: 'weekly', days: [1, 2, 3, 4, 5], times: [{ hour: 8, minute: 30 }], tz: 'Asia/Seoul' }, lastRun: { at: ago(300), result: 'ok' } },
  { id: 'r2', bot: 'chief', name: '받은편지함 정리', prompt: '중요 메일만 골라 알려줘', enabled: false, lastRunAt: null, nextRunAt: null,
    schedule: { kind: 'every', minutes: 120 } },
];
let demoSignIn: { id: string; engine: string } | null = null;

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
      return { accounts: demoAccounts };
    case 'account.add': {
      const kind = p.kind;
      const account: Record<string, unknown> =
        kind === 'api-key'
          ? {
              kind: 'api-key', id: p.id, label: p.label, skipUntil: null, error: null, status: 'unknown',
              provider: p.provider, baseUrl: p.baseUrl ?? null,
            }
          : kind === 'subscription'
            ? { kind: 'subscription', id: p.id, label: p.label, skipUntil: null, error: null, status: 'signed-out', engine: p.engine }
            : { kind: 'chatgpt', id: p.id, label: p.label, skipUntil: null, error: null, status: 'signed-in', clientId: p.clientId ?? 'demo' };
      const existing = demoAccounts.find((item) => item.id === account.id);
      if (existing) return existing;
      demoAccounts = [...demoAccounts, account];
      return account;
    }
    case 'account.remove':
      demoAccounts = demoAccounts.filter((item) => item.id !== p.id);
      return {};
    case 'account.rename': {
      demoAccounts = demoAccounts.map((item) => (item.id === p.id ? { ...item, label: p.label } : item));
      const found = demoAccounts.find((item) => item.id === p.id);
      if (!found) throw Object.assign(new Error(`no account ${String(p.id)}`), { code: 'not_found' });
      return found;
    }
    case 'account.test': {
      const found = demoAccounts.find((item) => item.id === p.id);
      if (!found) throw Object.assign(new Error(`no account ${String(p.id)}`), { code: 'not_found' });
      return { outcome: 'ok' };
    }
    case 'account.signIn': {
      const engine = String(p.engine ?? 'claude');
      demoSignIn = { id: String(p.id), engine };
      if (engine === 'grok') return { url: 'https://grok.example/device', userCode: 'DEMO-CODE', signIn: 'sgn-demo' };
      return { url: engine === 'claude' ? 'https://claude.ai/oauth/authorize?demo=1' : 'https://auth.example/login', signIn: 'sgn-demo' };
    }
    case 'account.signIn.code': {
      const engine = String(p.engine ?? 'claude');
      const target = engine === 'claude' ? p.id : demoSignIn?.engine === engine ? `engine:${engine}` : null;
      if (target !== null) {
        demoAccounts = demoAccounts.map((item) => (item.id === target ? { ...item, status: 'signed-in', error: null } : item));
      }
      demoSignIn = null;
      return { outcome: 'ok' };
    }
    case 'account.signIn.wait': {
      const engine = String(p.engine);
      demoAccounts = demoAccounts.map((item) => (item.id === `engine:${engine}` ? { ...item, status: 'signed-in', error: null } : item));
      demoSignIn = null;
      return { outcome: 'ok' };
    }
    case 'account.signIn.key': {
      const engine = String(p.engine);
      if (engine !== 'grok') return { outcome: 'ok' };
      if (!demoAccounts.some((item) => item.id === 'engine:grok')) {
        demoAccounts = [...demoAccounts, {
          kind: 'subscription', id: 'engine:grok', label: 'Grok Build', skipUntil: null, error: null, status: 'signed-in', engine: 'grok',
        }];
      } else {
        demoAccounts = demoAccounts.map((item) => (item.id === 'engine:grok' ? { ...item, status: 'signed-in', error: null } : item));
      }
      return { outcome: 'ok' };
    }
    case 'account.signIn.cancel':
      demoSignIn = null;
      return {};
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
      return { providers: demoWebSearch };
    case 'websearch.set': {
      const provider = String(p.provider);
      if (provider === 'google') {
        const account = demoAccounts.find((item) => item.id === p.account);
        if (account?.kind !== 'api-key' || account.provider !== 'google') {
          throw Object.assign(new Error(`${String(p.account)} is not a Google API-key account`), { code: 'invalid_params' });
        }
      }
      const saved: Record<string, unknown> = {
        provider, ready: true, month: 0, today: 0,
        ...(typeof p.apiKey === 'string' ? { last4: p.apiKey.slice(-4) } : {}),
        ...(typeof p.baseUrl === 'string' ? { baseUrl: p.baseUrl } : {}),
        ...(typeof p.account === 'string' ? { account: p.account } : {}),
      };
      const at = demoWebSearch.findIndex((item) => item.provider === provider);
      demoWebSearch = at === -1 ? [...demoWebSearch, saved] : demoWebSearch.map((item, i) => (i === at ? saved : item));
      return { providers: demoWebSearch };
    }
    case 'websearch.remove':
      demoWebSearch = demoWebSearch.filter((item) => item.provider !== p.provider);
      return { providers: demoWebSearch };
    case 'websearch.order': {
      const named = Array.isArray(p.providers) ? p.providers.map(String) : [];
      demoWebSearch = [
        ...named.flatMap((name) => demoWebSearch.filter((item) => item.provider === name)),
        ...demoWebSearch.filter((item) => !named.includes(String(item.provider))),
      ];
      return { providers: demoWebSearch };
    }
    case 'typesafe.get':
      return demoTypesafe;
    case 'typesafe.set':
      demoTypesafe = { status: 'set', last4: String(p.apiKey).slice(-4), checkedAt: demoNow() };
      return demoTypesafe;
    case 'typesafe.test':
      return demoTypesafe;
    case 'typesafe.remove':
      demoTypesafe = { status: 'none' };
      return demoTypesafe;
    case 'voice.status':
      return demoVoice;
    case 'voice.gpu.set': {
      if (p.url === null) {
        demoVoice = { ...demoVoice, gpuServer: null, external: null };
      } else {
        const same = (demoVoice.external as { url?: string } | null)?.url === p.url;
        const saved = (demoVoice.external as { keySaved?: boolean } | null)?.keySaved === true;
        demoVoice = { ...demoVoice, gpuServer: p.url, external: { url: p.url, keySaved: same && saved } };
      }
      return demoVoice;
    }
    case 'voice.external.set': {
      if (p.url === null) {
        demoVoice = { ...demoVoice, gpuServer: null, external: null };
        return demoVoice;
      }
      const before = demoVoice.external as { url?: string; keySaved?: boolean } | null;
      const same = before?.url === p.url;
      const keySaved = p.apiKey === null ? false : typeof p.apiKey === 'string' ? true : same && before?.keySaved === true;
      demoVoice = { ...demoVoice, gpuServer: p.url, external: { url: p.url, keySaved } };
      return demoVoice;
    }
    case 'voice.install': {
      demoVoice = p.target === 'gpu-tts'
        ? { ...demoVoice, gpu: { available: true, name: 'Demo GPU', state: { phase: 'installed' } } }
        : { ...demoVoice, builtin: { phase: 'installed' } };
      return demoVoice;
    }
    case 'voice.tts.voice.set':
      demoVoice = { ...demoVoice, ttsVoice: p.voice };
      return demoVoice;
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
        routines: typeof p.bot === 'string' ? demoRoutines.filter((item) => item.bot === p.bot) : demoRoutines,
      };
    case 'routine.create': {
      const routine: Record<string, unknown> = {
        id: p.id, bot: p.bot, name: p.name, prompt: p.prompt, schedule: p.schedule, enabled: p.enabled !== false,
        lastRunAt: null, nextRunAt: null,
      };
      demoRoutines = [...demoRoutines, routine];
      return routine;
    }
    case 'routine.update': {
      demoRoutines = demoRoutines.map((item) => (item.id === p.id ? { ...item, enabled: p.enabled } : item));
      return { id: p.id, enabled: p.enabled };
    }
    case 'routine.delete':
      demoRoutines = demoRoutines.filter((item) => item.id !== p.id);
      return {};
    case 'routine.run':
      return { id: 'run1', routine: p.id, status: 'running', card: null, startedAt: demoNow(), endedAt: null };
    case 'elicitation.list':
      return { elicitations: demoElicitations };
    case 'elicitation.answer': {
      const target = demoElicitations.find((item) => item.id === p.id);
      if (!target) {
        throw Object.assign(new Error(`no elicitation ${String(p.id)}`), { code: 'not_found' });
      }
      if (target.address !== p.connection || target.tool !== p.tool || target.step !== p.step) {
        throw Object.assign(new Error('this answer does not match the pending request'), { code: 'conflict' });
      }
      if (target.state !== 'pending') return target;
      let state: Elicitation['state'];
      if (p.action === 'accept') state = 'accepted';
      else if (p.action === 'decline') state = 'declined';
      else if (p.action === 'cancel') state = 'cancelled';
      else throw Object.assign(new Error('unknown action'), { code: 'invalid_params' });
      const updated: Elicitation = { ...target, state, decidedBy: 'demo', decidedAt: demoNow() };
      demoElicitations = demoElicitations.map((item) => (item.id === updated.id ? updated : item));
      return updated;
    }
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
    case 'worker.list': {
      const bot = typeof p.bot === 'string' ? p.bot : undefined;
      const team = typeof p.team === 'string' ? p.team : undefined;
      const finishedBefore = typeof p.finishedBefore === 'string' ? Date.parse(p.finishedBefore) : NaN;
      let workers = demoWorkers;
      if (team !== undefined) {
        const conversation = demoConversations.find((c) => c.id === team && c.kind === 'team');
        const members = new Set<string>((conversation?.members ?? []).map((member) => member.bot));
        for (const seat of conversation?.seats ?? []) members.add(seat.bot);
        workers = workers.filter((worker) => members.has(worker.bot));
      } else if (bot !== undefined) {
        workers = workers.filter((worker) => worker.bot === bot);
      }
      if (Number.isFinite(finishedBefore)) {
        workers = workers.filter((worker) => {
          if (worker.status !== 'done' && worker.status !== 'failed' && worker.status !== 'cancelled') return true;
          return Date.parse(worker.updatedAt) >= finishedBefore;
        });
      }
      return { workers };
    }
    default:
      return {};
  }
}
