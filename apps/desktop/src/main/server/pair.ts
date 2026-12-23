import { pairResponse, parse } from '@chaeyn/classify-protocol'

export type PairInput = {
  url: string
  code: string
  publicKey: string
  name: string
  headers: Record<string, string> | undefined
  fetch: (url: string, init: RequestInit) => Promise<Response>
}

type PairOutcome = { ok: true; device: string } | { ok: false; error: string }

function pairUrl(url: string): string {
  const parsed = new URL(url)
  parsed.protocol = parsed.protocol === 'wss:' ? 'https:' : 'http:'
  parsed.pathname = '/pair'
  parsed.search = ''
  parsed.hash = ''
  return parsed.toString()
}

const STATUS_ERRORS: Record<number, string> = {
  401: 'The pairing code is unknown, used, or expired. Run classify device pair on the server for a new one.',
  409: 'This device is already paired with the server. Revoke it there with classify device revoke, then pair again.',
}

export async function pairWithServer(input: PairInput): Promise<PairOutcome> {
  let response: Response
  try {
    response = await input.fetch(pairUrl(input.url), {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...input.headers },
      body: JSON.stringify({ code: input.code, publicKey: input.publicKey, name: input.name }),
      redirect: 'manual',
    })
  } catch (error) {
    return {
      ok: false,
      error: `Could not reach the server: ${error instanceof Error ? error.message : String(error)}`,
    }
  }
  if (!response.ok) {
    const known = STATUS_ERRORS[response.status]
    if (known) return { ok: false, error: known }
    if (response.status === 403 || (response.status >= 300 && response.status < 400)) {
      return {
        ok: false,
        error: `The server answered HTTP ${String(response.status)}. If it is behind Cloudflare Access, check this device's Cloudflare Access service token.`,
      }
    }
    return { ok: false, error: `Pairing failed with HTTP ${String(response.status)}.` }
  }
  const body: unknown = await response.json().catch(() => null)
  const parsed = parse(pairResponse, body)
  if (!parsed.ok)
    return { ok: false, error: 'The server answered pairing with an unexpected body.' }
  return { ok: true, device: parsed.value.device }
}
