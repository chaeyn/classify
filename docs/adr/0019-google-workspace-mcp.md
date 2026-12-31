# 0019. Google connectors use Google's Workspace MCP servers

- Status: accepted; point 5 is superseded by the 2026-12-31 owner decision (Google Workspace MCP is switched on from the next release, with Docs, Sheets, and Slides added by spec [0131](../specs/0131-google-workspace-connectors.md))
- Date: 2026-11-27
- Supersedes: [0018](0018-google-mcp-gateway.md)

## Context

ADR 0018 put Gmail, Calendar, and Drive behind a gateway Maru hosts, because Google had no remote MCP server for a personal account. Google now runs official remote Workspace MCP servers and a Workspace CLI. From 2027-02-01 its Workspace AI Tools Addendum requires an AI agent to use them instead of the REST APIs, and limits how long data fetched from Workspace may be kept (issue #1058).

Google's authorization server offers neither dynamic client registration nor a client metadata document, so Maru cannot sign in with one click without a shared client of its own. A shared client needs app verification, a restricted-scope assessment, and a billed quota shared by every user.

## Decision

1. **New catalog connectors call Google's servers** (`gmailmcp`, `calendarmcp`, and `drivemcp` `.googleapis.com`, path `/mcp/v1self`) with MCP OAuth, as `gmail-mcp`, `calendar-mcp`, and `drive-mcp`. By default a Google account signs in with one click through Maru's own Desktop OAuth client with "Use this client for an AI-powered agent" (owner decision 2026-11-28); its id and secret are filled in at build time, and a Desktop client's secret is not confidential. The person's own personal-mode client stays as an advanced option, and is the path when a build has no default client.
2. **The gateway stays until 2027-02-01, then retires.** The gateway connectors `gmail`, `calendar`, and `drive` stay beside the new ones, with their connections signed in, until 2027-02-01. From then the gateway's Google routes are refused. The Worker keeps serving Maru's client metadata document.
3. **Local agents read through Maru's connections and send through `gwscli`.** The briefing skill reads mail and calendars with `connector_call`, because `gwscli` waits for a person before it shows mail from an outside sender. Only the mail-send skill runs Google's Workspace CLI, with no input, and it fails at once when the CLI asks a question. The `stdio` bridge over the REST APIs goes with the gateway.
4. **Workspace data is short-lived.** A tool result from a Google connector is removed from the chat after at most 30 days, and at once when the account signs out or is removed.
5. **Built now, switched on in February 2027 (owner decision 2026-11-28).** Points 1, 2, and 4 sit behind one switch, `GOOGLE_MCP_ENABLED` in `packages/protocol/src/google-mcp.ts`, off in this release; `MARU_GOOGLE_MCP=1` turns it on for tests and dev. Point 3 and readable Gmail bodies are active now. The gateway's retirement code is in the repository and is not deployed until the cut-over. **Superseded on 2026-12-31:** the owner decided to switch Google Workspace MCP on from the next release for all six products, including Docs, Sheets, and Slides, with the gateway connectors staying only until 2027-02-01; see spec [0046](../specs/0046-google-mcp-gateway.md) and spec [0131](../specs/0131-google-workspace-connectors.md).

The design is spec [0046](../specs/0046-google-mcp-gateway.md).

## Consequences

- Connecting a Google account is one click, with Google's unverified-app warning until the app is verified. An unverified app serves at most 100 users, and verification of Gmail and Drive scopes needs a security assessment.
- Existing gateway connections stay signed in until 2027-02-01. Before then each account is added again to the `-mcp` connectors with the default or the person's own Google client.
- Sending mail, deleting events, and sharing files are not available until Maru's MCP client supports form elicitation. Mail stops as a Gmail draft.
- A future Maru Cloud has to choose between one shared project (review, billing) and one project per customer (this setup). Spec 0046 compares them.
