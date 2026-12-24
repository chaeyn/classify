import type { T } from '../i18n';
import type { Account } from '../protocol';
import { isHttpUrl, scrubSecret, type Validation } from './settingsForms.ts';

export const HTTP_PROVIDER_IDS = [
  'anthropic',
  'openai',
  'google',
  'xai',
  'openrouter',
  'openai-compatible',
] as const;
export type HttpProviderId = (typeof HTTP_PROVIDER_IDS)[number];

export const HTTP_PROVIDER_LABELS: Readonly<Record<HttpProviderId, string>> = {
  anthropic: 'Anthropic',
  openai: 'OpenAI',
  google: 'Google',
  xai: 'xAI',
  openrouter: 'OpenRouter',
  'openai-compatible': 'OpenAI-compatible',
};

export const ACCOUNT_ENGINE_IDS = ['claude', 'grok', 'antigravity'] as const;
export type AccountEngineId = (typeof ACCOUNT_ENGINE_IDS)[number];

export const SIGN_IN_ENGINE_IDS = [
  'claude',
  'codex',
  'copilot',
  'auggie',
  'kiro',
  'grok',
  'antigravity',
  'qwen',
  'opencode',
  'pi',
] as const;
export type SignInEngineId = (typeof SIGN_IN_ENGINE_IDS)[number];

export type SignInVariant = 'code' | 'wait' | 'on-device';

export type EngineSpec = {
  readonly id: SignInEngineId;
  readonly label: string;
  readonly signIn: SignInVariant;
  readonly apiKey: boolean;
  readonly codeAcceptsJson?: boolean;
  readonly codeAcceptsUrl?: boolean;
  readonly addable: boolean;
  readonly onDeviceCommand?: string;
};

const ENGINE_SPECS: Readonly<Record<SignInEngineId, EngineSpec>> = {
  claude: { id: 'claude', label: 'Claude', signIn: 'code', apiKey: false, addable: true },
  codex: { id: 'codex', label: 'Codex', signIn: 'wait', apiKey: true, addable: false, onDeviceCommand: 'codex login' },
  copilot: {
    id: 'copilot',
    label: 'GitHub Copilot',
    signIn: 'wait',
    apiKey: true,
    addable: false,
    onDeviceCommand: 'copilot login',
  },
  auggie: {
    id: 'auggie',
    label: 'Auggie',
    signIn: 'code',
    apiKey: true,
    codeAcceptsJson: true,
    addable: false,
    onDeviceCommand: 'auggie auth login',
  },
  kiro: { id: 'kiro', label: 'Kiro', signIn: 'wait', apiKey: true, addable: false, onDeviceCommand: 'kiro-cli login' },
  grok: { id: 'grok', label: 'Grok Build', signIn: 'wait', apiKey: true, addable: true, onDeviceCommand: 'grok login' },
  antigravity: {
    id: 'antigravity',
    label: 'Antigravity',
    signIn: 'code',
    apiKey: false,
    codeAcceptsUrl: true,
    addable: true,
    onDeviceCommand: 'agy acp --login',
  },
  qwen: { id: 'qwen', label: 'Qwen Code', signIn: 'on-device', apiKey: false, addable: false, onDeviceCommand: 'qwen, then /auth' },
  opencode: {
    id: 'opencode',
    label: 'OpenCode',
    signIn: 'on-device',
    apiKey: false,
    addable: false,
    onDeviceCommand: 'opencode auth login',
  },
  pi: { id: 'pi', label: 'Pi', signIn: 'on-device', apiKey: false, addable: false, onDeviceCommand: 'pi, then /login' },
};

export function engineSpecOf(engine: string): EngineSpec | null {
  return (ENGINE_SPECS as Readonly<Record<string, EngineSpec>>)[engine] ?? null;
}

export function addableAccountEngines(): readonly EngineSpec[] {
  return ACCOUNT_ENGINE_IDS.map((engine) => ENGINE_SPECS[engine]);
}

export function accountEnginesForSignIn(): readonly EngineSpec[] {
  return SIGN_IN_ENGINE_IDS.map((engine) => ENGINE_SPECS[engine]).filter((spec) => spec.signIn !== 'on-device');
}

export function accountProviderLabel(account: Account): string {
  if (account.kind === 'api-key') return HTTP_PROVIDER_LABELS[account.provider] ?? account.provider;
  if (account.kind === 'subscription') return engineSpecOf(account.engine)?.label ?? account.engine;
  return 'ChatGPT';
}

export function slugAccountId(prefix: string, label: string, now = Date.now()): string {
  const safePrefix = prefix
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._:-]+/g, '-')
    .replace(/^[^a-z0-9]+|[-]+$/g, '') || 'acc';
  const cleaned = label
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._:-]+/g, '-')
    .replace(/^[^a-z0-9]+|[-]+$/g, '')
    .slice(0, 48);
  return cleaned ? `${safePrefix}-${cleaned}` : `${safePrefix}-${now.toString(36)}`;
}

export function uniqueAccountId(base: string, taken: readonly string[]): string {
  const used = new Set(taken);
  if (!used.has(base)) return base;
  for (let n = 2; ; n += 1) {
    const next = `${base}-${n}`;
    if (!used.has(next)) return next;
  }
}

export function subscriptionAccountId(engine: AccountEngineId, label: string, taken: readonly string[]): string {
  if (engine !== 'claude') return `engine:${engine}`;
  return uniqueAccountId(slugAccountId('acc', label || 'claude'), taken);
}

export type ApiKeyAccountInput = {
  readonly id: string;
  readonly label: string;
  readonly provider: HttpProviderId;
  readonly apiKey: string;
  readonly baseUrl?: string;
};

export function validateApiKeyAccount(
  input: {
    readonly label: string;
    readonly provider: HttpProviderId;
    readonly apiKey: string;
    readonly baseUrl: string;
    readonly taken: readonly string[];
  },
  tr: T,
): Validation<ApiKeyAccountInput> {
  if (!(HTTP_PROVIDER_IDS as readonly string[]).includes(input.provider)) {
    return { ok: false, error: tr('account.error.provider') };
  }
  const apiKey = input.apiKey.trim();
  if (apiKey.length === 0) return { ok: false, error: tr('account.error.apiKeyRequired') };
  if (apiKey.length > 4096) return { ok: false, error: tr('account.error.apiKeyTooLong') };
  const rawLabel = input.label.trim();
  const label = rawLabel.length > 0 ? rawLabel : HTTP_PROVIDER_LABELS[input.provider];
  if (label.length > 200) return { ok: false, error: tr('account.error.labelTooLong') };
  const rawBaseUrl = input.baseUrl.trim();
  if (input.provider === 'openai-compatible' && rawBaseUrl.length === 0) {
    return { ok: false, error: tr('account.error.baseUrlRequired') };
  }
  if (rawBaseUrl.length > 0 && (rawBaseUrl.length > 2048 || !isHttpUrl(rawBaseUrl))) {
    return { ok: false, error: tr('account.error.baseUrlInvalid') };
  }
  const base = slugAccountId(input.provider, rawLabel.length > 0 ? rawLabel : input.provider);
  const id = uniqueAccountId(base, input.taken);
  return {
    ok: true,
    value: { id, label, provider: input.provider, apiKey, ...(rawBaseUrl.length > 0 ? { baseUrl: rawBaseUrl } : {}) },
  };
}

export type SubscriptionAccountInput = {
  readonly id: string;
  readonly label: string;
  readonly engine: AccountEngineId;
};

export function validateSubscriptionAccount(
  input: { readonly label: string; readonly engine: AccountEngineId; readonly taken: readonly string[] },
  tr: T,
): Validation<SubscriptionAccountInput> {
  const spec = engineSpecOf(input.engine);
  if (spec === null || !spec.addable) return { ok: false, error: tr('account.error.engine') };
  const rawLabel = input.label.trim();
  const label = rawLabel.length > 0 ? rawLabel : spec.label;
  if (label.length > 200) return { ok: false, error: tr('account.error.labelTooLong') };
  return {
    ok: true,
    value: { id: subscriptionAccountId(input.engine, rawLabel, input.taken), label, engine: input.engine },
  };
}

export function validateAccountLabel(raw: string, tr: T): Validation<string> {
  const label = raw.trim();
  if (label.length === 0) return { ok: false, error: tr('account.error.labelRequired') };
  if (label.length > 200) return { ok: false, error: tr('account.error.labelTooLong') };
  return { ok: true, value: label };
}

export type SignInTarget =
  | {
      readonly ok: true;
      readonly accountId: string;
      readonly targetId: string;
      readonly engine: SignInEngineId | null;
      readonly spec: EngineSpec;
      readonly variant: 'code' | 'wait';
    }
  | { readonly ok: false; readonly error: string };

export function accountSignInTarget(
  account: Account,
  primaryDeviceId: string | null | undefined,
  tr: T,
): SignInTarget {
  if (account.kind !== 'subscription') return { ok: false, error: tr('account.error.noSignIn') };
  const spec = engineSpecOf(account.engine);
  if (spec === null || spec.signIn === 'on-device') {
    return {
      ok: false,
      error: tr('account.error.onDevice', {
        engine: spec?.label ?? account.engine,
        command: spec?.onDeviceCommand ?? `${account.engine} login`,
      }),
    };
  }
  if (spec.id === 'claude') {
    return {
      ok: true,
      accountId: account.id,
      targetId: account.id,
      engine: null,
      spec,
      variant: spec.signIn,
    };
  }
  if (primaryDeviceId === null || primaryDeviceId === undefined || primaryDeviceId === '') {
    return { ok: false, error: tr('account.error.noPrimary') };
  }
  return {
    ok: true,
    accountId: account.id,
    targetId: primaryDeviceId,
    engine: spec.id,
    spec,
    variant: spec.signIn,
  };
}

export function validateSignInCode(engine: SignInEngineId | null, raw: string, tr: T): Validation<string> {
  const code = raw.trim();
  if (code.length === 0) return { ok: false, error: tr('account.error.codeRequired') };
  if (code.length > 4096) return { ok: false, error: tr('account.error.codeTooLong') };
  if (engine === 'claude') {
    return /^[A-Za-z0-9_#.~-]{8,1024}$/.test(code)
      ? { ok: true, value: code }
      : { ok: false, error: tr('account.error.codeClaude') };
  }
  if (engine === 'auggie') {
    try {
      const parsed: unknown = JSON.parse(code);
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return { ok: true, value: code };
      }
    } catch {
      // fall through to the shape error
    }
    return { ok: false, error: tr('account.error.codeJson') };
  }
  if (engine === 'antigravity') {
    return /^[!-~]{8,2048}$/.test(code)
      ? { ok: true, value: code }
      : { ok: false, error: tr('account.error.codeShape') };
  }
  return /^[!-~]{1,2048}$/.test(code)
    ? { ok: true, value: code }
    : { ok: false, error: tr('account.error.codeShape') };
}

export function validateSignInKey(raw: string, tr: T): Validation<string> {
  const value = raw.trim();
  if (value.length === 0) return { ok: false, error: tr('account.error.keyRequired') };
  if (value.length > 4096) return { ok: false, error: tr('account.error.keyTooLong') };
  return { ok: true, value };
}

export function scrubSignInCode(text: string, rawCode: string): string {
  const code = rawCode.trim();
  if (code === '') return text;
  let out = scrubSecret(text, code);
  const param = /[?&]code=([^&#]+)/.exec(code);
  if (param !== null) {
    const encoded = param[1];
    if (encoded !== undefined && encoded.length >= 4) {
      out = scrubSecret(out, encoded);
      try {
        const decoded = decodeURIComponent(encoded);
        if (decoded.length >= 4) out = scrubSecret(out, decoded);
      } catch {
        // keep the encoded form only
      }
    }
  }
  try {
    const parsed: unknown = JSON.parse(code);
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const secrets = Object.values(parsed as Record<string, unknown>)
        .filter((value): value is string => typeof value === 'string' && value.length >= 8)
        .sort((a, b) => b.length - a.length);
      out = secrets.reduce((clean, secret) => scrubSecret(clean, secret), out);
    }
  } catch {
    // not JSON
  }
  return out;
}

export const CHATGPT_ALTERNATIVE_PROVIDER: HttpProviderId = 'openai';
