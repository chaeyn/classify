# Host your own Google gateway

Gmail, Google Calendar, Google Drive, Google Docs, Google Sheets, and Google Slides connect to Google's own Workspace MCP servers by default. The gateway connectors `gmail`, `calendar`, and `drive` stay only until 2027-02-01 and can sign in through a Google gateway: the Cloudflare Worker in `workers/google-mcp`. Classify does not use any gateway until you give it one. This guide deploys the gateway to your own Cloudflare account and connects Classify to it. The design is spec [0046](specs/0046-google-mcp-gateway.md), section "Gateway access".

You need a Cloudflare account with a domain on it, a Google Cloud project, Node 24, and Wrangler (`npx wrangler`). Run every command from `workers/google-mcp`.

## 1. Google OAuth client

1. In the Google Cloud console, enable the Gmail API, the Google Calendar API, and the Google Drive API for your project.
2. On the OAuth consent screen, add the scopes the gateway asks for: `openid`, `email`, and the Gmail, Calendar, and Drive scopes in `catalog/google/server/tools.mjs` (`SCOPES`). Add yourself, and anyone you will invite, as test users while the app is in Testing.
3. Create an OAuth client of type **Web application**. Add the authorized redirect URI `https://<your gateway host>/callback`.
4. Keep the client id and client secret for step 3.

## 2. KV namespace and domain

1. Create the KV namespace: `npx wrangler kv namespace create OAUTH_KV`. Put the id it prints into `kv_namespaces[0].id` in `wrangler.jsonc`.
2. In `wrangler.jsonc`, set `routes[0].pattern` to your gateway host and `vars.ISSUER` to `https://<your gateway host>`. Keep these edits in your own copy; do not commit your host.

## 3. Secrets

```sh
npx wrangler secret put GOOGLE_CLIENT_ID
npx wrangler secret put GOOGLE_CLIENT_SECRET
npx wrangler secret put COOKIE_KEY
```

`COOKIE_KEY` is at least 32 random characters, for example the output of `openssl rand -base64 48`. For `wrangler dev`, copy `.dev.vars.example` to `.dev.vars` and fill the same three values.

## 4. Allow list

The gateway admits only the Google accounts on its allow list, and an empty list admits nobody. Add your own account first:

```sh
node scripts/allow-list.ts add you@example.com --note me
node scripts/allow-list.ts add @example.com --note "whole domain"
node scripts/allow-list.ts list
node scripts/allow-list.ts remove someone@example.com
```

`remove` also revokes the grants that account holds, and the gateway refuses that account at its next refresh or tool call. KV stores a SHA-256 hash of each entry, not the address, so `list` prints hashes and your notes. Add `--local` to work on the `wrangler dev` namespace.

## 5. Deploy

```sh
npx wrangler deploy
```

Open `https://<your gateway host>/` to check that the Worker answers.

## 6. Connect Classify

In Classify, open Connect apps, then Gmail, Google Calendar, or Google Drive. Paste `https://<your gateway host>` into **Gateway URL** and press Connect. A filled **Gateway URL** signs in through the gateway while the Google MCP path stays on. Each Google account signs in once per app.

To invite someone, add their account to the allow list, then send them this link:

```text
classify://connect/google?gateway=https://<your gateway host>
```

It opens Connect apps with the Gateway URL filled. They still press Connect themselves.

## What passes through the gateway

Mail, events, and file content pass through the gateway on their way between Google and the person's Classify Server. The gateway stores no content. Google's tokens are kept only in an encrypted grant that the token in the person's Classify Server unlocks. As the owner, you can see the hashed allow list and Cloudflare's request logs. Tell the people you invite this before they connect.

The gateway's Google routes stop on 2027-02-01, when Google requires agents to use its own Workspace MCP servers (spec [0046](specs/0046-google-mcp-gateway.md), "The cut-over on 2027-02-01").
