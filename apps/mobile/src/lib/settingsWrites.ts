import { t } from '../i18n';
import type {
  VoiceInstallTarget,
  VoiceStatus,
  VoiceTtsVoice,
  WebSearchProviderName,
  WebSearchState,
  TypesafeState,
} from '../protocol';
import { call } from './server';
import {
  planVoiceExternalSave,
  scrubSecrets,
  validateHttpUrl,
  validateVoiceApiKey,
  validateWebSearchKey,
  type VoiceTtsVoiceId,
  type WebSearchKeyProviderId,
} from './settingsForms';

function failure(error: unknown, secrets: readonly string[] = []): Error {
  const message = error instanceof Error ? error.message : String(error);
  return new Error(scrubSecrets(message, secrets));
}

export async function setWebSearchKey(
  provider: WebSearchKeyProviderId,
  rawApiKey: string,
): Promise<WebSearchState> {
  const checked = validateWebSearchKey(rawApiKey, t);
  if (!checked.ok) throw new Error(checked.error);
  try {
    return await call('websearch.set', { provider, apiKey: checked.value });
  } catch (error) {
    throw failure(error, [checked.value]);
  }
}

export async function setWebSearchGoogle(account: string): Promise<WebSearchState> {
  return call('websearch.set', { provider: 'google', account });
}

export async function setWebSearchSearxng(rawBaseUrl: string, rawToken: string): Promise<WebSearchState> {
  const url = validateHttpUrl(rawBaseUrl, t);
  if (!url.ok) throw new Error(url.error);
  const token = rawToken.trim();
  if (token.length > 0) {
    const checked = validateWebSearchKey(token, t);
    if (!checked.ok) throw new Error(checked.error);
    try {
      return await call('websearch.set', {
        provider: 'searxng',
        baseUrl: url.value,
        token: checked.value,
      });
    } catch (error) {
      throw failure(error, [checked.value]);
    }
  }
  return call('websearch.set', { provider: 'searxng', baseUrl: url.value });
}

export async function removeWebSearchProvider(provider: WebSearchProviderName): Promise<WebSearchState> {
  return call('websearch.remove', { provider });
}

export async function orderWebSearch(providers: readonly WebSearchProviderName[]): Promise<WebSearchState> {
  if (providers.length === 0) throw new Error(t('settings.error.providerRequired'));
  return call('websearch.order', { providers: [...providers] });
}

export async function setTypesafeKey(rawApiKey: string): Promise<TypesafeState> {
  const checked = validateWebSearchKey(rawApiKey, t);
  if (!checked.ok) throw new Error(checked.error);
  try {
    return await call('typesafe.set', { apiKey: checked.value });
  } catch (error) {
    throw failure(error, [checked.value]);
  }
}

export async function testTypesafe(): Promise<TypesafeState> {
  return call('typesafe.test', {});
}

export async function removeTypesafe(): Promise<TypesafeState> {
  return call('typesafe.remove', {});
}

export async function setVoiceGpuServer(rawUrl: string | null): Promise<VoiceStatus> {
  if (rawUrl === null) return call('voice.gpu.set', { url: null });
  const url = validateHttpUrl(rawUrl, t);
  if (!url.ok) throw new Error(url.error);
  return call('voice.gpu.set', { url: url.value });
}

export async function setVoiceExternalServer(
  rawUrl: string | null,
  rawApiKey?: string | null,
): Promise<VoiceStatus> {
  if (rawUrl === null) return call('voice.external.set', { url: null });
  const url = validateHttpUrl(rawUrl, t);
  if (!url.ok) throw new Error(url.error);
  if (rawApiKey === null) {
    return call('voice.external.set', { url: url.value, apiKey: null });
  }
  const trimmed = (rawApiKey ?? '').trim();
  if (trimmed.length > 0) {
    const key = validateVoiceApiKey(trimmed, t);
    if (!key.ok) throw new Error(key.error);
    try {
      return await call('voice.external.set', { url: url.value, apiKey: key.value });
    } catch (error) {
      throw failure(error, [key.value]);
    }
  }
  return call('voice.external.set', { url: url.value });
}

export async function clearVoiceExternalKey(rawUrl: string): Promise<VoiceStatus> {
  return setVoiceExternalServer(rawUrl, null);
}

export async function removeVoiceExternalServer(): Promise<VoiceStatus> {
  return setVoiceExternalServer(null);
}

export async function saveVoiceExternalServer(
  rawUrl: string,
  rawApiKey: string,
  hasSavedKey: boolean,
): Promise<VoiceStatus> {
  const plan = planVoiceExternalSave(rawUrl, rawApiKey, hasSavedKey, t);
  if (!plan.ok) throw new Error(plan.error);
  if (plan.mode === 'gpu') return setVoiceGpuServer(plan.url);
  return setVoiceExternalServer(plan.url, plan.apiKey);
}

export async function installVoice(target: VoiceInstallTarget = 'builtin'): Promise<VoiceStatus> {
  return call('voice.install', { target });
}

export async function setVoiceTtsVoice(voice: VoiceTtsVoiceId | VoiceTtsVoice): Promise<VoiceStatus> {
  return call('voice.tts.voice.set', { voice });
}
