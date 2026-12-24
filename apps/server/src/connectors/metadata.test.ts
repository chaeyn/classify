import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseClientMetadata } from "@chaeyn/classify-sign-in";

const metadataPath = new URL("../../../web/oauth/client-metadata.json", import.meta.url);
const SITE_URL = "https://classify.chaeyn.com/oauth/client-metadata.json";
const GATEWAY_URL = "https://google.maru.chaeyn.com/oauth/client-metadata.json";

function published(): Record<string, unknown> {
  return JSON.parse(readFileSync(metadataPath, "utf8")) as Record<string, unknown>;
}

describe("connector client metadata", () => {
  it("parses the published loopback document", () => {
    expect(parseClientMetadata(published())).toEqual({
      clientId: SITE_URL,
      redirectUris: ["http://127.0.0.1/oauth/callback", "http://localhost/oauth/callback"],
    });
    expect(published()).toMatchObject({ client_name: "Classify", client_uri: "https://classify.chaeyn.com" });
  });

  it.skipIf(process.env.CLASSIFY_OAUTH_METADATA_FETCH !== "1").each([
    [SITE_URL, published()],
    [GATEWAY_URL, { ...published(), client_id: GATEWAY_URL, client_uri: "https://google.maru.chaeyn.com" }],
  ])("serves %s as the repository file when CLASSIFY_OAUTH_METADATA_FETCH=1", async (url, expected) => {
    const response = await fetch(url);
    expect(response.ok).toBe(true);
    expect(await response.json()).toEqual(expected);
  });
});
