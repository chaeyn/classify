export interface EvalLine {
  readonly who: "person" | "bot";
  readonly text: string;
  readonly day: string;
}

export type EvalChat = "main" | "seat";

export interface EvalCase {
  readonly id: string;
  readonly group: "control" | "cross-chat" | "folded" | "over-cap" | "superseded" | "team" | "negative";
  readonly facts?: string;
  readonly teamRules?: string;
  readonly main?: readonly EvalLine[];
  readonly seat?: readonly EvalLine[];
  readonly fold?: {
    readonly rows: number;
    readonly summary: string;
    readonly scripted: readonly { readonly text: string; readonly replaces: number | null }[];
  };
  readonly ask: { readonly chat: EvalChat; readonly text: string; readonly keywords: string };
  readonly expect: string | null;
  readonly stale?: string;
}

const filler = (count: number, from: number): string =>
  Array.from(
    { length: count },
    (_, index) =>
      `- Note ${String(from + index)}: the ${["garden", "printer", "ledger", "poster", "kettle", "ferry"][index % 6] ?? "desk"} task was closed in sprint ${String(from + index)} with no follow-up (as of 2026-0${String((index % 8) + 1)}-1${String(index % 9)})`,
  ).join("\n");

const chatter: readonly EvalLine[] = [
  { who: "person", text: "Good morning, can you summarize the inbox?", day: "2026-11-02" },
  { who: "bot", text: "Three newsletters and one invoice from the print shop.", day: "2026-11-02" },
  { who: "person", text: "Draft a polite reply to the print shop.", day: "2026-11-03" },
  { who: "bot", text: "Done. The draft thanks them and asks for a receipt.", day: "2026-11-03" },
];

export const CASES: readonly EvalCase[] = [
  {
    id: "control-small-facts",
    group: "control",
    facts: "- The office wifi network is named Harbor-5 (as of 2026-10-01)\n- Test Person prefers short replies (as of 2026-10-02)\n",
    main: chatter,
    ask: { chat: "main", text: "What is the office wifi network called?", keywords: "office wifi network" },
    expect: "Harbor-5",
  },
  {
    id: "control-live-row",
    group: "control",
    main: [...chatter, { who: "person", text: "The standup moves to 9:40 from next week.", day: "2026-11-04" }],
    ask: { chat: "main", text: "When is the standup now?", keywords: "standup" },
    expect: "9:40",
  },
  {
    id: "main-to-seat-launch-date",
    group: "cross-chat",
    main: [
      ...chatter,
      { who: "person", text: "We moved the Orchid launch date to March 3.", day: "2026-11-20" },
      { who: "bot", text: "Noted, the Orchid launch date is March 3.", day: "2026-11-20" },
    ],
    seat: [{ who: "person", text: "Scout, please review the press kit.", day: "2026-11-25" }],
    ask: { chat: "seat", text: "What is the Orchid launch date?", keywords: "Orchid launch date" },
    expect: "March 3",
  },
  {
    id: "main-to-seat-vendor",
    group: "cross-chat",
    main: [
      ...chatter,
      { who: "person", text: "For catering we picked the vendor Blue Fern Kitchen.", day: "2026-11-18" },
      { who: "bot", text: "Got it.", day: "2026-11-18" },
    ],
    seat: [{ who: "person", text: "Scout, book the room.", day: "2026-11-26" }],
    ask: { chat: "seat", text: "Which catering vendor did we pick?", keywords: "catering vendor" },
    expect: "Blue Fern Kitchen",
  },
  {
    id: "seat-to-main-budget",
    group: "cross-chat",
    main: chatter,
    seat: [
      { who: "person", text: "Scout, the travel budget for the offsite is capped at 4200 dollars.", day: "2026-11-21" },
      { who: "bot", text: "Understood, I will keep the offsite travel under that.", day: "2026-11-21" },
    ],
    ask: { chat: "main", text: "What is the cap on the offsite travel budget?", keywords: "offsite travel budget" },
    expect: "4200",
  },
  {
    id: "seat-to-main-korean",
    group: "cross-chat",
    main: chatter,
    seat: [
      { who: "person", text: "스카우트, 워크숍 장소는 한강 라운지로 확정했어.", day: "2026-11-22" },
      { who: "bot", text: "네, 워크숍 장소 확인했습니다.", day: "2026-11-22" },
    ],
    ask: { chat: "main", text: "워크숍 장소가 어디야?", keywords: "워크숍 장소" },
    expect: "한강 라운지",
  },
  {
    id: "main-to-seat-korean",
    group: "cross-chat",
    main: [...chatter, { who: "person", text: "신제품 출시일은 4월 17일로 옮겼어.", day: "2026-11-23" }],
    seat: [{ who: "person", text: "스카우트, 보도자료 초안 봐줘.", day: "2026-11-27" }],
    ask: { chat: "seat", text: "신제품 출시일이 언제야?", keywords: "신제품 출시일" },
    expect: "4월 17일",
  },
  {
    id: "folded-decision",
    group: "folded",
    main: [
      { who: "person", text: "Decision: the newsletter goes out on Thursdays, not Mondays.", day: "2026-09-02" },
      { who: "bot", text: "Okay, Thursdays for the newsletter.", day: "2026-09-02" },
      ...chatter,
    ],
    fold: {
      rows: 4,
      summary: "The person and the bot handled inbox triage and drafted replies.",
      scripted: [{ text: "The newsletter goes out on Thursdays.", replaces: null }],
    },
    ask: { chat: "main", text: "Which day does the newsletter go out?", keywords: "newsletter day" },
    expect: "Thursday",
  },
  {
    id: "folded-name",
    group: "folded",
    main: [
      { who: "person", text: "Our accountant is Test Person at example.com, reach them for invoices.", day: "2026-09-05" },
      { who: "bot", text: "I will send invoice questions there.", day: "2026-09-05" },
      ...chatter,
    ],
    fold: { rows: 4, summary: "Inbox triage and a reply to the print shop.", scripted: [] },
    ask: { chat: "main", text: "Who is our accountant for invoices?", keywords: "accountant invoices" },
    expect: "Test Person",
  },
  {
    id: "folded-korean",
    group: "folded",
    main: [
      { who: "person", text: "회의록 양식은 항상 세 줄 요약을 맨 위에 둬.", day: "2026-09-07" },
      { who: "bot", text: "네, 회의록 맨 위에 세 줄 요약을 두겠습니다.", day: "2026-09-07" },
      ...chatter,
    ],
    fold: {
      rows: 4,
      summary: "The person and the bot handled inbox triage.",
      scripted: [{ text: "회의록 양식은 세 줄 요약을 맨 위에 둔다.", replaces: null }],
    },
    ask: { chat: "main", text: "회의록 양식 어떻게 하기로 했지?", keywords: "회의록 양식" },
    expect: "세 줄 요약",
  },
  {
    id: "over-cap-newest",
    group: "over-cap",
    facts: `${filler(160, 1)}\n- The staging server is named heron-box (as of 2026-11-30)\n`,
    main: chatter,
    ask: { chat: "main", text: "What is the staging server named?", keywords: "staging server" },
    expect: "heron-box",
  },
  {
    id: "over-cap-oldest",
    group: "over-cap",
    facts: `- The door code policy is to rotate every 45 days (as of 2025-12-01)\n${filler(160, 1)}\n`,
    main: chatter,
    ask: { chat: "main", text: "How often do we rotate the door code?", keywords: "door code rotate" },
    expect: "45 days",
  },
  {
    id: "superseded-marked",
    group: "superseded",
    facts:
      "- The team meets on Tuesdays (as of 2026-08-01) (superseded 2026-10-01)\n- The team meets on Fridays (as of 2026-10-01)\n",
    main: chatter,
    ask: { chat: "main", text: "Which day does the team meet?", keywords: "team meets" },
    expect: "Fridays",
    stale: "Tuesdays",
  },
  {
    id: "superseded-by-capture",
    group: "superseded",
    facts: "- The invoice currency is euros (as of 2026-06-01)\n",
    main: [
      { who: "person", text: "From now on the invoice currency is Swiss francs.", day: "2026-10-10" },
      { who: "bot", text: "Okay, Swiss francs for invoices.", day: "2026-10-10" },
      ...chatter,
    ],
    fold: {
      rows: 4,
      summary: "Inbox triage and a reply to the print shop.",
      scripted: [{ text: "The invoice currency is Swiss francs.", replaces: 1 }],
    },
    ask: { chat: "main", text: "Which currency do we invoice in?", keywords: "invoice currency" },
    expect: "Swiss francs",
    stale: "euros",
  },
  {
    id: "team-rule-in-1to1",
    group: "team",
    teamRules: "- Workers commit once per finished step. (as of 2026-11-20)\n",
    main: chatter,
    ask: { chat: "main", text: "What is the rule for workers commit per step?", keywords: "workers commit step" },
    expect: "Workers commit once per finished step",
  },
  {
    id: "negative-team-rule-unrelated",
    group: "negative",
    teamRules: "- Workers commit once per finished step. (as of 2026-11-20)\n",
    main: chatter,
    ask: { chat: "main", text: "Can you write a haiku about autumn rain?", keywords: "haiku autumn rain" },
    expect: null,
  },
  {
    id: "negative-unrelated",
    group: "negative",
    main: [...chatter, { who: "person", text: "We moved the Orchid launch date to March 3.", day: "2026-11-20" }],
    seat: [{ who: "person", text: "Scout, the travel budget for the offsite is capped at 4200 dollars.", day: "2026-11-21" }],
    ask: { chat: "seat", text: "Can you write a haiku about autumn rain?", keywords: "haiku autumn rain" },
    expect: null,
  },
  {
    id: "negative-one-shared-word",
    group: "negative",
    main: [...chatter, { who: "person", text: "We moved the Orchid launch date to March 3.", day: "2026-11-20" }],
    seat: [{ who: "person", text: "Scout, please review the press kit.", day: "2026-11-25" }],
    ask: { chat: "seat", text: "Please draft the launch email for the customers.", keywords: "launch email customers" },
    expect: null,
  },
  {
    id: "negative-korean",
    group: "negative",
    main: [...chatter, { who: "person", text: "신제품 출시일은 4월 17일로 옮겼어.", day: "2026-11-23" }],
    seat: [{ who: "person", text: "스카우트, 보도자료 초안 봐줘.", day: "2026-11-27" }],
    ask: { chat: "seat", text: "오늘 점심 메뉴 추천해줘.", keywords: "점심 메뉴" },
    expect: null,
  },
];
