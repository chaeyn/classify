import type { RouteLine } from "../team-route.js";
import { TEAMS, type RouteCase } from "./cases.test-util.js";

interface ThreadPost {
  readonly id: string;
  readonly post: string;
  readonly quoted?: string;
  readonly answer: readonly string[];
  readonly orAnswer?: readonly string[];
  readonly readers: readonly string[];
  readonly attention?: readonly string[];
  readonly workers: readonly string[];
  readonly replies: readonly RouteLine[];
}

interface RouteThread {
  readonly id: string;
  readonly team: keyof typeof TEAMS;
  readonly posts: readonly ThreadPost[];
}

const bot = (author: string, text: string): RouteLine => ({ author, text });

export const THREADS: readonly RouteThread[] = [
  {
    id: "classify-release-week",
    team: "classify",
    posts: [
      {
        id: "status",
        post: "@Classify PM where are we on Friday's stable?",
        answer: ["pm"],
        readers: [],
        workers: [],
        replies: [
          bot(
            "Classify PM",
            "Release 20261212 is staged. QA's regression pass is Thursday, and the typing indicator issue #1520 is in review.",
          ),
        ],
      },
      {
        id: "qa-320",
        post: "@Classify QA can you also cover the team thread at 320px?",
        answer: ["qa"],
        readers: [],
        workers: [],
        replies: [bot("Classify QA", "Yes, I'll add the 320px team-thread pass to Thursday's run.")],
      },
      {
        id: "websocket",
        post: "the typing indicator worker should use websocket events, not polling",
        answer: ["pm"],
        readers: ["arch"],
        attention: ["arch"],
        workers: [],
        replies: [
          bot("Classify PM", "Noted, I'll tell the worker on #1520 to switch to websocket events."),
          bot("Classify Architect", "[conflict] The issue specifies polling every 2 s; I'll update the issue to websocket."),
        ],
      },
      {
        id: "move-stable",
        post: "let's move Friday's stable to Monday to give QA room",
        answer: ["pm"],
        readers: ["qa"],
        workers: [],
        replies: [bot("Classify PM", "Monday it is. I'll move the release notes and post the new date.")],
      },
      {
        id: "arch-comment",
        post: "@Classify Architect please add the websocket design change as a comment on #1520",
        answer: ["arch"],
        readers: [],
        workers: [],
        replies: [bot("Classify Architect", "Comment added to #1520 with the websocket event design.")],
      },
      {
        id: "weekend",
        post: "perfect, have a good weekend everyone",
        answer: ["jarvis"],
        orAnswer: ["pm"],
        readers: [],
        workers: [],
        replies: [bot("Jarvis", "You too! I'll keep an eye on the release channel.")],
      },
    ],
  },
  {
    id: "shop-restock-campaign",
    team: "shop",
    posts: [
      {
        id: "draft",
        post: "@마케터 연말 세일 뉴스레터 초안 언제 볼 수 있어?",
        answer: ["mkt"],
        readers: [],
        workers: [],
        replies: [bot("마케터", "내일 오전까지 초안 공유드릴게요. 코트 재입고 12월 15일 안내를 넣었습니다.")],
      },
      {
        id: "stock",
        post: "@재고봇 코트 재고 지금 몇 벌이야?",
        answer: ["stock"],
        readers: [],
        workers: [],
        replies: [bot("재고봇", "현재 12벌 남았고 150벌 발주해 둔 상태입니다.")],
      },
      {
        id: "slip",
        post: "공장에서 연락 왔는데 코트 재입고가 12월 22일로 밀렸대",
        answer: ["stock"],
        readers: ["mkt"],
        attention: ["mkt"],
        workers: [],
        replies: [
          bot("재고봇", "확인했습니다. 입고 예정일을 22일로 수정할게요."),
          bot("마케터", "[blocker] 뉴스레터에 15일로 안내해 둬서 오늘 중으로 22일로 고쳐야 합니다."),
        ],
      },
      {
        id: "promo",
        post: "@마케터 뉴스레터에 1+1 프로모션도 추가해줘. @재고봇 그 물량 감당 가능해?",
        answer: ["mkt", "stock"],
        readers: [],
        workers: [],
        replies: [
          bot("마케터", "1+1 문구 추가할게요."),
          bot("재고봇", "150벌이면 1+1 75세트 가능합니다."),
        ],
      },
      {
        id: "cs-template",
        post: "@상담봇 1+1 프로모션 환불 문의 답변 템플릿도 준비해줘",
        answer: ["cs"],
        readers: [],
        workers: [],
        replies: [bot("상담봇", "프로모션 환불 기준 포함해 템플릿 초안 만들게요.")],
      },
      {
        id: "weekend",
        post: "다들 주말 잘 보내요 👋",
        answer: ["hana"],
        orAnswer: ["mkt"],
        readers: [],
        workers: [],
        replies: [bot("하나", "좋은 주말 보내세요!")],
      },
    ],
  },
  {
    id: "lab-churn-report",
    team: "lab",
    posts: [
      {
        id: "ada-churn",
        post: "@Ada what does churn look like for the Q3 cohort?",
        answer: ["ada"],
        readers: [],
        workers: [],
        replies: [
          bot("Ada", "Monthly churn is 6.2% overall for the Q3 cohort. The survival chart is in the notebook."),
        ],
      },
      {
        id: "scout-papers",
        post: "@Scout what do the retention papers say?",
        answer: ["scout"],
        readers: [],
        workers: [],
        replies: [
          bot("Scout", "Three papers so far report 5-7% monthly churn as typical for consumer subscription apps."),
        ],
      },
      {
        id: "b2b",
        post: "let's restrict the churn report to B2B accounts only",
        answer: ["ada"],
        readers: ["scout"],
        attention: ["scout"],
        workers: [],
        replies: [
          bot("Ada", "Rerunning the cohort on B2B accounts only."),
          bot("Scout", "[conflict] My survey covers consumer subscription apps; I'll re-scope it to B2B retention."),
        ],
      },
      {
        id: "definition",
        post: "use 90-day inactivity as the churn definition from now on",
        answer: ["ada"],
        readers: ["scout"],
        workers: [],
        replies: [bot("Ada", "Switching the churn definition to 90-day inactivity and rerunning.")],
      },
      {
        id: "csv",
        post: "@Ada export the B2B churn table as CSV when the rerun finishes",
        answer: ["ada"],
        readers: [],
        workers: [],
        replies: [bot("Ada", "Will do, I'll attach the CSV to the notebook.")],
      },
      {
        id: "evening",
        post: "thanks both, have a good evening",
        answer: ["ada"],
        orAnswer: ["lead"],
        readers: [],
        workers: [],
        replies: [bot("Ada", "Good evening!")],
      },
    ],
  },
];

export function threadCases(thread: RouteThread): RouteCase[] {
  const recent: RouteLine[] = [];
  return thread.posts.map((post) => {
    const item: RouteCase = {
      id: `${thread.id}/${post.id}`,
      split: "holdout",
      team: thread.team,
      tags: [],
      recent: recent.slice(-12),
      post: post.post,
      ...(post.quoted === undefined ? {} : { quoted: post.quoted }),
      answer: post.answer,
      ...(post.orAnswer === undefined ? {} : { orAnswer: post.orAnswer }),
      readers: post.readers,
      ...(post.attention === undefined ? {} : { attention: post.attention }),
      workers: post.workers,
    };
    recent.push({ author: "person", text: post.post }, ...post.replies);
    return item;
  });
}