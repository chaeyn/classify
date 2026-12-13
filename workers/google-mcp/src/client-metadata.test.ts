import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseClientMetadata } from "../../../packages/sign-in/src/mcp.js";
import { handle } from "./handler.js";
import { testEnv } from "./serve.test-util.js";

const published = new URL("../../../apps/web/oauth/client-metadata.json", import.meta.url);
const GATEWAY_CLIENT_ID = "https://google.maru.chaeyn.com/oauth/client-metadata.json";

describe("client metadata document", () => {
  it("keeps serving the site's document under the gateway's own client id for saved connections", async () => {
    const { env } = testEnv({ clientId: "", clientSecret: "", cookieKey: "" });
    const response = await handle(new Request(GATEWAY_CLIENT_ID), env);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/json");
    expect(response.headers.get("cache-control")).toBe("public, max-age=3600");
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
    const document: unknown = await response.json();
    expect(document).toEqual({
      ...(JSON.parse(readFileSync(published, "utf8")) as Record<string, unknown>),
      client_id: GATEWAY_CLIENT_ID,
      client_uri: "https://google.maru.chaeyn.com",
    });
  });

  it("passes the checks a Notion-like authorization server makes", async () => {
    const { env } = testEnv();
    const response = await handle(new Request(GATEWAY_CLIENT_ID), env);
    const document = (await response.json()) as Record<string, unknown>;
    const parsed = parseClientMetadata(document);
    expect(parsed.clientId).toBe(GATEWAY_CLIENT_ID);
    expect(parsed.redirectUris.every((uri) => new URL(uri).port === "")).toBe(true);
    expect(document.token_endpoint_auth_method).toBe("none");
    expect(document).not.toHaveProperty("client_secret");
    expect(document.grant_types).toEqual(["authorization_code", "refresh_token"]);
  });

  it("names a fork's own issuer and refuses other methods", async () => {
    const { env } = testEnv({ issuer: "https://gateway.example.com" });
    const response = await handle(new Request("https://gateway.example.com/oauth/client-metadata.json"), env);
    expect(await response.json()).toMatchObject({ client_id: "https://gateway.example.com/oauth/client-metadata.json" });
    const posted = await handle(new Request(GATEWAY_CLIENT_ID, { method: "POST", body: "{}" }), env);
    expect(posted.status).toBe(404);
  });
});
