import type { Product } from "../../../catalog/google/server/tools.mjs";
import { escapeHtml, webPage, type PageLanguage } from "../../../packages/sign-in/src/web-page.js";

const CONSENT_TEXT = {
  en: {
    products: { gmail: "Gmail", calendar: "Google Calendar", drive: "Google Drive" },
    title: (product: string) => `Connect ${product}`,
    asking: (name: string) => `${name} is asking to use your Google account through Classify.`,
    abilities: {
      gmail: "It will be able to read mail, create drafts, and send mail.",
      calendar: "It will be able to view calendars and list, create, change, and delete events.",
      drive: "It will be able to view, share, and delete files.",
    },
    storage: "Classify stores the Google tokens only as an encrypted grant.",
    approve: "Approve",
    deny: "Deny",
  },
  ko: {
    products: { gmail: "Gmail", calendar: "Google Calendar", drive: "Google Drive" },
    title: (product: string) => `${product} 연결`,
    asking: (name: string) => `${name}에서 Classify를 통해 Google 계정 사용을 요청했어요.`,
    abilities: {
      gmail: "허용하면 메일을 읽고, 임시 보관 메일을 만들고, 메일을 보낼 수 있어요.",
      calendar: "허용하면 캘린더를 보고, 일정을 조회, 생성, 변경, 삭제할 수 있어요.",
      drive: "허용하면 파일을 보고, 공유하고, 삭제할 수 있어요.",
    },
    storage: "Classify는 Google 토큰을 암호화된 권한으로만 저장해요.",
    approve: "허용",
    deny: "거부",
  },
} as const;

export function consentPage(input: {
  readonly clientName: string;
  readonly product: Product;
  readonly txn: string;
  readonly language: PageLanguage;
}): string {
  const text = CONSENT_TEXT[input.language];
  const title = text.title(text.products[input.product]);
  return webPage({
    language: input.language,
    title,
    body: `<main class="card">
<h1>${escapeHtml(title)}</h1>
<p>${escapeHtml(text.asking(input.clientName))}</p>
<p>${escapeHtml(text.abilities[input.product])} ${escapeHtml(text.storage)}</p>
<form class="actions" method="post" action="/authorize">
<input type="hidden" name="txn" value="${escapeHtml(input.txn)}">
<button class="button" type="submit" name="decision" value="deny">${text.deny}</button>
<button class="button primary" type="submit" name="decision" value="approve">${text.approve}</button>
</form>
</main>`,
  });
}

export function privacyPage(): string {
  return webPage({
    language: "en",
    title: "Privacy",
    body: `<main class="card wide">
<h1>Privacy</h1>
<p>Classify's Google gateway passes tool calls for Gmail, Calendar, and Drive to Google. A call includes the arguments the user's own Classify sent and the answer Google returned.</p>
<p>The gateway stores an encrypted grant in Cloudflare KV. The encryption key is wrapped by the token the user's Classify holds. The stored bytes cannot be read without that token. There is no separate copy of a Google token.</p>
<p>The gateway is invite-only. Its owner keeps a list of invited Google accounts as SHA-256 hashes of the address or domain, and the gateway links each grant to that hash so the owner can revoke it. Mail, events, and file content pass through the gateway and are not stored.</p>
<p>Gmail and Drive use restricted Google scopes. Until a security assessment is finished, they work only for test users added on the Google consent screen. Calendar uses sensitive scopes and can be used more widely after app verification.</p>
<p>The paths <code>/.well-known/oauth-authorization-server</code>, <code>/.well-known/oauth-protected-resource</code>, <code>/register</code>, <code>/authorize</code>, <code>/token</code>, <code>/callback</code>, and <code>/mcp/</code> are reserved for this gateway.</p>
</main>`,
  });
}

export function homePage(): string {
  return webPage({
    language: "en",
    title: "Classify Google",
    body: `<main class="card">
<h1>Classify Google</h1>
<p>This host signs Classify into Gmail, Calendar, and Drive. Read the <a href="/privacy">privacy policy</a>.</p>
</main>`,
  });
}
