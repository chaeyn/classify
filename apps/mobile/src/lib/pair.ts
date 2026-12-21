import { t } from '../i18n';
import { pairResponse, parse } from '../protocol';
import { mapPairBodyError, mapPairNetworkError, mapPairStatus, type PairFailure } from './pairLink';

export function pairUrl(url: string): string {
  const parsed = new URL(url);
  parsed.protocol = parsed.protocol === 'wss:' ? 'https:' : 'http:';
  parsed.pathname = '/pair';
  parsed.search = '';
  parsed.hash = '';
  return parsed.toString();
}

function failureText(failure: PairFailure): string {
  return t(failure.key, failure.params);
}

export async function pairWithServer(input: {
  url: string;
  code: string;
  publicKey: string;
  name: string;
  headers?: Record<string, string>;
}): Promise<{ ok: true; device: string } | { ok: false; error: string }> {
  let response: Response;
  try {
    response = await fetch(pairUrl(input.url), {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...input.headers },
      body: JSON.stringify({ code: input.code, publicKey: input.publicKey, name: input.name, kind: 'client' }),
    });
  } catch (error) {
    return {
      ok: false,
      error: failureText(mapPairNetworkError(error instanceof Error ? error.message : String(error))),
    };
  }
  if (!response.ok) {
    return { ok: false, error: failureText(mapPairStatus(response.status)) };
  }
  const body: unknown = await response.json().catch(() => null);
  const parsed = parse(pairResponse, body);
  if (!parsed.ok) {
    const type = response.headers.get('content-type') ?? t('common.unknown');
    return { ok: false, error: failureText(mapPairBodyError(response.status, type)) };
  }
  return { ok: true, device: parsed.value.device };
}
