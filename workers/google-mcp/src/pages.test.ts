import { describe, expect, it } from "vitest";
import { WEB_TOKENS } from "../../../packages/sign-in/src/web-page.js";
import { handle } from "./handler.js";
import { consentPage, homePage, privacyPage } from "./pages.js";
import { testEnv } from "./serve.test-util.js";

describe("gateway pages", () => {
  it("inline the web token sheet and load nothing else", () => {
    for (const page of [consentPage({ clientName: "Maru", product: "gmail", txn: "t", language: "en" }), homePage(), privacyPage()]) {
      expect(page).toContain(`<style>${WEB_TOKENS}`);
      expect(page.replace(WEB_TOKENS, "")).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(/i);
      expect(page).not.toMatch(/<link|<script|@import|url\(/);
    }
  });

  it("escape the client name and transaction and post the decision to /authorize", () => {
    const page = consentPage({ clientName: '<img src=x onerror="a">', product: "drive", txn: 'x"><b>', language: "en" });
    expect(page).not.toContain("<img");
    expect(page).toContain("&lt;img src=x onerror=&quot;a&quot;&gt;");
    expect(page).toContain('value="x&quot;&gt;&lt;b&gt;"');
    expect(page).toContain('method="post" action="/authorize"');
    expect(page).toContain('class="button primary" type="submit" name="decision" value="approve">Approve</button>');
    expect(page).toContain('class="button" type="submit" name="decision" value="deny">Deny</button>');
  });

  it("speak Korean on the consent page when the browser asks for it", async () => {
    const { env } = testEnv();
    const registered = await handle(
      new Request("https://google.maru.chaeyn.com/register", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          client_name: "Maru",
          redirect_uris: ["http://127.0.0.1:9/oauth/callback"],
          grant_types: ["authorization_code", "refresh_token"],
          response_types: ["code"],
          token_endpoint_auth_method: "none",
        }),
      }),
      env,
    );
    const { client_id: clientId } = (await registered.json()) as { client_id: string };
    const url = new URL("https://google.maru.chaeyn.com/authorize");
    url.searchParams.set("response_type", "code");
    url.searchParams.set("client_id", clientId);
    url.searchParams.set("redirect_uri", "http://127.0.0.1:9/oauth/callback");
    url.searchParams.set("code_challenge", "a".repeat(43));
    url.searchParams.set("code_challenge_method", "S256");
    url.searchParams.set("resource", "https://google.maru.chaeyn.com/mcp/calendar");
    url.searchParams.set("state", "state-1");
    const korean = await handle(new Request(url, { headers: { "accept-language": "ko-KR,ko;q=0.9,en;q=0.8" } }), env);
    const ko = await korean.text();
    expect(ko).toContain('<html lang="ko">');
    expect(ko).toContain(">허용</button>");
    expect(ko).toContain(">거부</button>");
    const english = await handle(new Request(url, { headers: { "accept-language": "fr-FR,en;q=0.5" } }), env);
    const en = await english.text();
    expect(en).toContain('<html lang="en">');
    expect(en).toContain("<h1>Connect Google Calendar</h1>");
  });
});
