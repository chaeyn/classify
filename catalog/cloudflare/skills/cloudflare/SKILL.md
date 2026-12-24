---
description: Work with Cloudflare zones, DNS records, and Workers.
---

# Cloudflare

The connector talks to Cloudflare's API MCP server. It reaches the whole Cloudflare API through one tool, so the effect of a call is not known from its name: treat every call as irreversible.

## Settings: sign in

The user does this once per Cloudflare account. There is nothing to create or paste first.

1. In Classify, open Settings, then Connectors, then Cloudflare, then Add account.
2. The browser opens Cloudflare's sign-in. Sign in, pick the account, and approve the permissions the work needs, and nothing wider.
3. Back in Classify, test the connection. A sign-in without the zones the work needs fails the test with the zone named in the error.

From a terminal: `classify connector signin cloudflare --label <label>`, which opens the browser the same way.

## Reading

1. `whoami` says which account is signed in and what it may do. Run it first when a call is refused, so the answer names the permission instead of guessing.
2. `search` finds the API operation for a job by description, without touching the network.
3. `docs` searches Cloudflare's documentation.
4. `execute` runs a request against the API. Reading with it is still an irreversible call as far as the permission rules go, so prefer `search` when the user only wants to know what exists.

## Changing

- Read the zone and the record first, then change only what the user named.
- A DNS change, a cache purge, and a deletion cannot be undone from here. Show the record, the type, and the value in the answer before the call, and again after it.
- Never purge a whole zone when the user named a URL or a tag.

## Reporting

- Name the zone and the record in the answer. A record id alone is not an answer.
- When a call fails, quote the API's error and say which permission it names. Do not ask for wider permissions on your own.
- Never write the token, or a value read from the API that looks like one, into a message or a log.
