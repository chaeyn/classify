# Connector proof (spec 0028, task C1)

This proof checks remote MCP sign-in and calls end to end: discovery, each way Maru can be a client, PKCE, the loopback redirect and the pasted URL, moving a credential to a second process and refreshing there, both protocol shapes with the pinned SDK (`@modelcontextprotocol/client`), tool counts and definition sizes, and which annotations a server sends. The findings are in spec 0028 §10 ("C1 findings").

| File | What it holds |
| --- | --- |
| `checks.ts` | The checks, shared by the script and the tests. Each prints `pass`, `fail`, or `skip` with what it saw |
| `signin.ts` | Discovery (RFC 9728, RFC 8414), the client order of §4.1, the authorization request and token exchange on the SDK's helpers, and refresh. The loopback listener, `state`, and the pasted URL come from `src/accounts/oauth.ts` |
| `handoff.ts`, `refresh-child.ts` | Writes the credential to a mode 0600 file in a temporary folder and refreshes it in a second Node process, as the primary will |
| `mcp.ts` | Lists tools with the 2026-07-28 shape pinned and with the older `initialize` handshake, measures the definitions, counts annotations, and makes one call through Maru's own MCP client (`src/connectors/client.ts`) |
| `fake-auth.ts`, `fake-mcp.ts`, `fake.ts` | The recorded fake authorization server and fake MCP server the tests use, with faults for each refusal |
| `fixtures/` | The recorded shapes the fakes serve: authorization server metadata, protected resource metadata, Maru's client metadata document, and a tool list. Synthetic only |
| `targets.ts`, `run.ts` | The real services and the opt-in script |

## Against the fake

`npm test -w @chaeyn/classify-server` runs `proof.test.ts`, which uses only the fake. `npm run proof:connectors -w @chaeyn/classify-server` prints the same checks against the fake. Neither needs the opt-in variable or a network.

## Against real services (opt-in)

Nothing signs in to a real account unless `CLASSIFY_CONNECTOR_PROOF=1` is set. Without it, `--target <id>` prints `not run` and what that target would record. With it, the script opens the browser (or, with `--paste`, prints the URL and reads the redirect URL back), runs every check, and exits non-zero when one fails. It never prints a token. `--save <dir>` writes the raw tool list there; it can hold real ids, so keep that folder outside the repository and turn what you learn into synthetic fixtures.

| Variable | Use |
| --- | --- |
| `CLASSIFY_CONNECTOR_PROOF=1` | Opt in |
| `CLASSIFY_CONNECTOR_PROOF_URL` | The server URL, required for the Google targets (from the vendor's MCP page) |
| `CLASSIFY_CONNECTOR_PROOF_CLIENT_ID`, `CLASSIFY_CONNECTOR_PROOF_CLIENT_SECRET` | The user's own client, for the typed path |
| `MARU_OAUTH_CLIENT_METADATA_URL` | Maru's client metadata document URL, for that path |
| `CLASSIFY_CONNECTOR_PROOF_TOOL`, `CLASSIFY_CONNECTOR_PROOF_TOOL_ARGS` | A read-only tool and its JSON arguments, for the `call` check |
| `CLASSIFY_CONNECTOR_PROOF_SCOPE` | Scopes to ask for, when the server lists none |

Run each once with the browser and once with `--paste`:

```sh
npm run proof:connectors -w @chaeyn/classify-server -- --target slack
CLASSIFY_CONNECTOR_PROOF=1 CLASSIFY_CONNECTOR_PROOF_CLIENT_ID=… CLASSIFY_CONNECTOR_PROOF_CLIENT_SECRET=… \
  npm run proof:connectors -w @chaeyn/classify-server -- --target slack
CLASSIFY_CONNECTOR_PROOF=1 CLASSIFY_CONNECTOR_PROOF_URL=… CLASSIFY_CONNECTOR_PROOF_CLIENT_ID=… CLASSIFY_CONNECTOR_PROOF_CLIENT_SECRET=… \
  npm run proof:connectors -w @chaeyn/classify-server -- --target google-personal --paste
CLASSIFY_CONNECTOR_PROOF=1 MARU_OAUTH_CLIENT_METADATA_URL=… \
  npm run proof:connectors -w @chaeyn/classify-server -- --target figma
CLASSIFY_CONNECTOR_PROOF=1 CLASSIFY_CONNECTOR_PROOF_TOOL=flow_get_my_profile \
  npm run proof:connectors -w @chaeyn/classify-server -- --target flow
```

| Target | Client | What it records |
| --- | --- | --- |
| `google-personal` | The user's own desktop client (typed) | Whether Google's remote servers accept a personal account with that client, and the refusal text if not (decides the C14 bridge) |
| `gmail`, `calendar`, `drive` | The same typed client | Tool count and sizes, annotations, both protocol shapes, refresh in a second process |
| `slack` | The user's own Slack app (typed) | The registration paths offered, loopback port rules, the pasted URL, refresh, tools, annotations, protocol shapes |
| `figma` | Maru's client metadata document, then dynamic registration | Whether the server admits Maru, and the refusal text if not |
| `flow` | Maru's client metadata document, then dynamic registration | Whether Flow's separate authorization server admits Maru, the client used, tool count against the published list, and one read with `flow_get_my_profile` |
