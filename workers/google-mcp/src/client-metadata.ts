import type { GatewayEnv } from "./env.js";
import { json } from "./http.js";

export const CLIENT_METADATA_PATH = "/oauth/client-metadata.json";

function clientMetadataDocument(issuer: string): Record<string, unknown> {
  return {
    client_id: `${issuer}${CLIENT_METADATA_PATH}`,
    client_name: "Classify",
    client_uri: issuer,
    redirect_uris: ["http://127.0.0.1/oauth/callback", "http://localhost/oauth/callback"],
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
  };
}

export function serveClientMetadata(env: GatewayEnv): Response {
  return json(clientMetadataDocument(env.issuer), 200, { "cache-control": "public, max-age=3600" });
}
