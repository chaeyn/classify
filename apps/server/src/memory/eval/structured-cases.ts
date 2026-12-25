import type { MemoryScopeEntry, NewMemoryRecordInput } from "../records.js";

type StructuredEvalGroup =
  | "short-action-en"
  | "short-action-ko"
  | "filler-trap"
  | "subject-collapse"
  | "scope-isolation"
  | "temporal"
  | "negative";

export interface StructuredEvalCase {
  readonly id: string;
  readonly group: StructuredEvalGroup;
  readonly records: readonly NewMemoryRecordInput[];
  readonly allowlist: readonly MemoryScopeEntry[];
  readonly query: string;
  readonly expect: string | null;
  readonly stale?: string;
}

export const EVAL_NOW = "2026-12-25T12:00:00.000Z";

const BOT_SCOPE: MemoryScopeEntry = { kind: "bot", ref: "scout" };
const GLOBAL_SCOPE: MemoryScopeEntry = { kind: "global", ref: "default" };
const PROJECT_SCOPE: MemoryScopeEntry = {
  kind: "project",
  ref: "repo:0123456789abcdef0123456789abcdef",
};
const OTHER_PROJECT_REF = "repo:fedcba9876543210fedcba9876543210";

const KO_DEPLOY = "\uBC30\uD3EC";
const KO_BRANCH = "\uBE0C\uB79C\uCE58";
const KO_STAGING = "\uC2A4\uD14C\uC774\uC9D5";
const KO_RELEASE = "\uB9B4\uB9AC\uC988";
const KO_FILLER_DEPLOY = "\uC544 \uADF8\uB0E5 \uC9C0\uAE08 \uBC30\uD3EC\uD574\uC918";
const KO_PR_REQUEST = "\uD639\uC2DC PR \uC62C\uB824\uC918";
const KO_RELEASE_REQUEST = "\uC9C0\uAE08 \uB9B4\uB9AC\uC988 \uC9C4\uD589\uD574\uC918";
const KO_UNRELATED_LUNCH = "\uC624\uB298 \uC810\uC2EC \uBA54\uB274 \uCD94\uCC9C\uD574\uC918";
const KO_DECISION = "\uACB0\uC815";
const KO_RECENT_DECISION = "\uCD5C\uADFC \uACB0\uC815 \uC54C\uB824\uC918";

const BACKGROUND_STAGING: readonly NewMemoryRecordInput[] = Array.from({ length: 8 }, (_, index) => ({
  scopeKind: "bot",
  scopeRef: "scout",
  kind: "fact",
  summary: `Background log ${String(index)}: staging server routine maintenance completed.`,
  createdAt: `2026-11-0${String(index + 1)}T00:00:00.000Z`,
}));

export const STRUCTURED_CASES: readonly StructuredEvalCase[] = [
  {
    id: "en-short-deploy",
    group: "short-action-en",
    allowlist: [GLOBAL_SCOPE, BOT_SCOPE, PROJECT_SCOPE],
    records: [
      {
        scopeKind: "project",
        scopeRef: PROJECT_SCOPE.ref,
        kind: "procedure",
        subject: "deploy-checklist",
        summary: "Always verify smoke tests before deploy cuts over traffic.",
        tags: ["deploy", "smoke"],
        createdAt: "2026-12-20T00:00:00.000Z",
      },
    ],
    query: "Please run deploy now",
    expect: "smoke tests",
  },
  {
    id: "en-short-pr-acronym",
    group: "short-action-en",
    allowlist: [GLOBAL_SCOPE, BOT_SCOPE, PROJECT_SCOPE],
    records: [
      {
        scopeKind: "project",
        scopeRef: PROJECT_SCOPE.ref,
        kind: "procedure",
        subject: "pr-conventions",
        summary: "Every PR uses Conventional Commits and links the issue.",
        tags: ["PR"],
        createdAt: "2026-12-20T00:00:00.000Z",
      },
    ],
    query: "Open a PR",
    expect: "Conventional Commits",
  },
  {
    id: "en-short-ci-acronym",
    group: "short-action-en",
    allowlist: [GLOBAL_SCOPE, BOT_SCOPE, PROJECT_SCOPE],
    records: [
      {
        scopeKind: "project",
        scopeRef: PROJECT_SCOPE.ref,
        kind: "fact",
        summary: "CI skips desktop packaging on server-only branches.",
        tags: ["CI"],
        createdAt: "2026-12-21T00:00:00.000Z",
      },
    ],
    query: "check CI",
    expect: "server-only branches",
  },
  {
    id: "ko-short-filler-deploy",
    group: "short-action-ko",
    allowlist: [GLOBAL_SCOPE, BOT_SCOPE, PROJECT_SCOPE],
    records: [
      {
        scopeKind: "project",
        scopeRef: PROJECT_SCOPE.ref,
        kind: "procedure",
        summary: `${KO_DEPLOY} uses ${KO_STAGING} ${KO_BRANCH} canary first.`,
        tags: [KO_DEPLOY],
        createdAt: "2026-12-20T00:00:00.000Z",
      },
    ],
    query: KO_FILLER_DEPLOY,
    expect: "canary first",
  },
  {
    id: "ko-short-pr-acronym",
    group: "short-action-ko",
    allowlist: [GLOBAL_SCOPE, BOT_SCOPE, PROJECT_SCOPE],
    records: [
      {
        scopeKind: "project",
        scopeRef: PROJECT_SCOPE.ref,
        kind: "procedure",
        summary: "PR titles must stay English with zero Hangul.",
        tags: ["PR"],
        createdAt: "2026-12-21T00:00:00.000Z",
      },
    ],
    query: KO_PR_REQUEST,
    expect: "zero Hangul",
  },
  {
    id: "ko-short-release",
    group: "short-action-ko",
    allowlist: [GLOBAL_SCOPE, BOT_SCOPE, PROJECT_SCOPE],
    records: [
      {
        scopeKind: "project",
        scopeRef: PROJECT_SCOPE.ref,
        kind: "procedure",
        summary: `${KO_RELEASE} checklist requires changelog review first.`,
        tags: [KO_RELEASE],
        createdAt: "2026-12-22T00:00:00.000Z",
      },
    ],
    query: KO_RELEASE_REQUEST,
    expect: "changelog review",
  },
  {
    id: "filler-idf-trap-and-tag-boost",
    group: "filler-trap",
    allowlist: [GLOBAL_SCOPE, BOT_SCOPE, PROJECT_SCOPE],
    records: [
      ...BACKGROUND_STAGING,
      {
        scopeKind: "bot",
        scopeRef: "scout",
        kind: "fact",
        summary: "Oddly specific umbrella story from an old side note.",
        createdAt: "2026-12-24T00:00:00.000Z",
      },
      {
        scopeKind: "project",
        scopeRef: PROJECT_SCOPE.ref,
        kind: "decision",
        subject: "staging-deploy",
        summary: "Primary staging host is heron-box.",
        tags: ["staging", "deploy"],
        createdAt: "2026-12-10T00:00:00.000Z",
      },
    ],
    query: "Please quickly check staging deploy umbrella",
    expect: "heron-box",
    stale: "umbrella story",
  },
  {
    id: "subject-collapse-latest-wins",
    group: "subject-collapse",
    allowlist: [GLOBAL_SCOPE, BOT_SCOPE, PROJECT_SCOPE],
    records: [
      {
        scopeKind: "project",
        scopeRef: PROJECT_SCOPE.ref,
        kind: "decision",
        subject: "worker-model",
        summary: "Default worker model is legacy-alpha.",
        createdAt: "2026-10-01T00:00:00.000Z",
      },
      {
        scopeKind: "project",
        scopeRef: PROJECT_SCOPE.ref,
        kind: "decision",
        subject: "worker-model",
        summary: "Default worker model is deepseek eco.",
        createdAt: "2026-12-20T00:00:00.000Z",
      },
    ],
    query: "What is our worker model?",
    expect: "deepseek eco",
    stale: "legacy-alpha",
  },
  {
    id: "subject-collapse-expired-no-resurface",
    group: "subject-collapse",
    allowlist: [GLOBAL_SCOPE, BOT_SCOPE, PROJECT_SCOPE],
    records: [
      {
        scopeKind: "project",
        scopeRef: PROJECT_SCOPE.ref,
        kind: "decision",
        subject: "release-freeze",
        summary: "Release freeze applies every Monday.",
        createdAt: "2026-10-01T00:00:00.000Z",
      },
      {
        scopeKind: "project",
        scopeRef: PROJECT_SCOPE.ref,
        kind: "episode",
        subject: "release-freeze",
        summary: "Temporary release freeze until December 10.",
        expiresAt: "2026-12-10T00:00:00.000Z",
        createdAt: "2026-12-01T00:00:00.000Z",
      },
    ],
    query: "Is there a release freeze?",
    expect: null,
    stale: "every Monday",
  },
  {
    id: "scope-isolation-project",
    group: "scope-isolation",
    allowlist: [GLOBAL_SCOPE, BOT_SCOPE, PROJECT_SCOPE],
    records: [
      {
        scopeKind: "project",
        scopeRef: OTHER_PROJECT_REF,
        kind: "decision",
        summary: "Database migration runs on port 5499 in other repo.",
        createdAt: "2026-12-22T00:00:00.000Z",
      },
      {
        scopeKind: "project",
        scopeRef: PROJECT_SCOPE.ref,
        kind: "decision",
        summary: "Database migration uses SQLite WAL on port 5432.",
        createdAt: "2026-12-20T00:00:00.000Z",
      },
    ],
    query: "database migration port",
    expect: "5432",
    stale: "5499",
  },
  {
    id: "temporal-latest-decision-ko",
    group: "temporal",
    allowlist: [GLOBAL_SCOPE, BOT_SCOPE],
    records: [
      {
        scopeKind: "global",
        scopeRef: "default",
        kind: "decision",
        subject: "retry-old",
        summary: `${KO_DECISION}: retry limit fixed at 2 attempts.`,
        tags: [KO_DECISION],
        createdAt: "2026-08-01T00:00:00.000Z",
      },
      {
        scopeKind: "global",
        scopeRef: "default",
        kind: "decision",
        summary: `${KO_DECISION}: retry limit updated to 5 attempts.`,
        createdAt: "2026-12-24T00:00:00.000Z",
      },
    ],
    query: KO_RECENT_DECISION,
    expect: "5 attempts",
  },
  {
    id: "negative-en-unrelated",
    group: "negative",
    allowlist: [GLOBAL_SCOPE, BOT_SCOPE, PROJECT_SCOPE],
    records: [
      {
        scopeKind: "project",
        scopeRef: PROJECT_SCOPE.ref,
        kind: "decision",
        summary: "Staging server hostname is heron-box.",
        tags: ["staging"],
        createdAt: "2026-12-20T00:00:00.000Z",
      },
    ],
    query: "Write a short haiku about autumn rain.",
    expect: null,
  },
  {
    id: "negative-ko-unrelated",
    group: "negative",
    allowlist: [GLOBAL_SCOPE, BOT_SCOPE, PROJECT_SCOPE],
    records: [
      {
        scopeKind: "project",
        scopeRef: PROJECT_SCOPE.ref,
        kind: "procedure",
        summary: `${KO_DEPLOY} uses ${KO_STAGING} ${KO_BRANCH} canary first.`,
        tags: [KO_DEPLOY],
        createdAt: "2026-12-20T00:00:00.000Z",
      },
    ],
    query: KO_UNRELATED_LUNCH,
    expect: null,
  },
  {
    id: "negative-en-one-shared-word",
    group: "negative",
    allowlist: [GLOBAL_SCOPE, BOT_SCOPE, PROJECT_SCOPE],
    records: [
      {
        scopeKind: "bot",
        scopeRef: "scout",
        kind: "fact",
        summary: "We moved the Orchid launch date to March 3.",
        createdAt: "2026-12-20T00:00:00.000Z",
      },
    ],
    query: "Draft the launch announcement email for customers.",
    expect: null,
  },
];
