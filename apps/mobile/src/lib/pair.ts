import { t } from '../i18n';
import { pairResponse, parse } from '../protocol';

export function pairUrl(url: string): string {
  const parsed = new URL(url);
  parsed.protocol = parsed.protocol === 'wss:' ? 'https:' : 'http:';
  parsed.pathname = '/pair';
  parsed.search = '';
  parsed.hash = '';
  return parsed.toString();
}

const STATUS_ERRORS = { 401: 'pair.error.401', 409: 'pair.error.409' } as const;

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
    return { ok: false, error: t('pair.error.unreachable', { message: error instanceof Error ? error.message : String(error) }) };
  }
  if (!response.ok) {
    const known = STATUS_ERRORS[response.status as keyof typeof STATUS_ERRORS];
    if (known) return { ok: false, error: t(known) };
    if (response.status === 403 || (response.status >= 300 && response.status < 400)) {
      return { ok: false, error: t('pair.error.access', { status: response.status }) };
    }
    return { ok: false, error: t('pair.error.failed', { status: response.status }) };
  }
  const body: unknown = await response.json().catch(() => null);
  const parsed = parse(pairResponse, body);
  if (!parsed.ok) {
    const type = response.headers.get('content-type') ?? t('common.unknown');
    return {
      ok: false,
      error: t('pair.error.notMaru', { status: response.status, type }),
    };
  }
  return { ok: true, device: parsed.value.device };
}
