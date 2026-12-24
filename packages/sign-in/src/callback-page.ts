import { createHash } from "node:crypto";
import { escapeHtml, webPage, type PageLanguage } from "./web-page.js";

export type CallbackState = "ok" | "failed" | "received";

export type CallbackResult = {
  readonly ok: boolean;
  readonly title?: string;
  readonly message?: string;
  readonly detail?: string;
};

export type LoopbackPage = {
  readonly returnUrl?: string;
  readonly language?: PageLanguage;
  readonly result?: Promise<CallbackResult>;
};

export type CallbackPageInput = {
  readonly state: CallbackState;
  readonly language: PageLanguage;
  readonly title?: string;
  readonly message?: string;
  readonly detail?: string;
  readonly returnUrl?: string;
};

export const RETURN_SCHEME = "classify:";
const RETURN_SCHEMES = new Set([RETURN_SCHEME, "maru:"]);

export const CALLBACK_TEXT = {
  en: {
    okTitle: "Signed in",
    okMessage: "Go back to Classify to keep going.",
    failedTitle: "Sign-in failed",
    failedMessage: "Go back to Classify to see why, then try again.",
    receivedTitle: "Back to Classify",
    receivedMessage: "Classify is finishing the sign-in. Go back to Classify to see the result.",
    details: "Details",
    open: "Open Classify",
    close: "You can close this tab.",
  },
  ko: {
    okTitle: "로그인했어요",
    okMessage: "Classify로 돌아가 이어서 하세요.",
    failedTitle: "로그인하지 못했어요",
    failedMessage: "Classify로 돌아가 이유를 확인하고 다시 시도하세요.",
    receivedTitle: "Classify로 돌아가세요",
    receivedMessage: "Classify가 로그인을 마무리하고 있어요. Classify로 돌아가 결과를 확인하세요.",
    details: "자세히",
    open: "Classify 열기",
    close: "이 탭은 닫아도 돼요.",
  },
} as const satisfies Record<PageLanguage, Record<string, string>>;

export const CALLBACK_SCRIPT =
  'try{var a=document.getElementById("open");if(a&&!sessionStorage.getItem("classify-return")){sessionStorage.setItem("classify-return","1");location.href=a.href}}catch(e){}';

export const CALLBACK_CSP = `default-src 'none'; style-src 'unsafe-inline'; script-src 'sha256-${createHash("sha256").update(CALLBACK_SCRIPT).digest("base64")}'; img-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'`;

export function returnUrlOf(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  try {
    const url = new URL(raw);
    return RETURN_SCHEMES.has(url.protocol) ? url.href : undefined;
  } catch {
    return undefined;
  }
}

export function callbackPage(input: CallbackPageInput): string {
  const text = CALLBACK_TEXT[input.language];
  const title = clean(input.title) ?? defaultTitle(input.state, input.language);
  const message = clean(input.message) ?? defaultMessage(input.state, input.language);
  const detail = clean(input.detail);
  const returnUrl = returnUrlOf(input.returnUrl);
  const mark = input.state === "ok" ? "✓" : input.state === "failed" ? "!" : "→";
  return webPage({
    language: input.language,
    title: `${title} · Classify`,
    body: [
      `<main class="card status ${input.state}" data-state="${input.state}">`,
      `<div class="mark" aria-hidden="true">${mark}</div>`,
      `<h1>${escapeHtml(title)}</h1>`,
      `<p class="message">${escapeHtml(message)}</p>`,
      detail === undefined
        ? ""
        : `<details class="detail"><summary>${escapeHtml(text.details)}</summary><p>${escapeHtml(detail)}</p></details>`,
      returnUrl === undefined
        ? ""
        : `<p class="actions"><a class="button primary" id="open" href="${escapeHtml(returnUrl)}">${escapeHtml(text.open)}</a></p>`,
      `<p class="note">${escapeHtml(text.close)}</p>`,
      "</main>",
      returnUrl === undefined ? "" : `<script>${CALLBACK_SCRIPT}</script>`,
    ].join(""),
  });
}

function defaultTitle(state: CallbackState, language: PageLanguage): string {
  const text = CALLBACK_TEXT[language];
  if (state === "ok") return text.okTitle;
  if (state === "failed") return text.failedTitle;
  return text.receivedTitle;
}

function defaultMessage(state: CallbackState, language: PageLanguage): string {
  const text = CALLBACK_TEXT[language];
  if (state === "ok") return text.okMessage;
  if (state === "failed") return text.failedMessage;
  return text.receivedMessage;
}

function clean(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.replace(/\s+/g, " ").trim();
  if (trimmed.length === 0) return undefined;
  return trimmed.length > 600 ? `${trimmed.slice(0, 600)}…` : trimmed;
}
