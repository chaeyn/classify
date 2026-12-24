import { t } from '../i18n';
import type { Account, Result } from '../protocol';
import { call, key } from './server';
import {
  accountSignInTarget,
  engineSpecOf,
  scrubSignInCode,
  validateAccountLabel,
  validateApiKeyAccount,
  validateSignInCode,
  validateSignInKey,
  validateSubscriptionAccount,
  type AccountEngineId,
  type ApiKeyAccountInput,
  type HttpProviderId,
  type SignInEngineId,
  type SignInVariant,
} from './accountForms';
import { scrubSecret } from './settingsForms';

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export type AccountTestSummary = { readonly ok: boolean; readonly error?: string };

export async function addApiKeyAccount(
  input: {
    readonly label: string;
    readonly provider: HttpProviderId;
    readonly apiKey: string;
    readonly baseUrl: string;
    readonly existingIds: readonly string[];
  },
): Promise<{ readonly account: Account; readonly test: AccountTestSummary }> {
  const checked = validateApiKeyAccount(
    {
      label: input.label,
      provider: input.provider,
      apiKey: input.apiKey,
      baseUrl: input.baseUrl,
      taken: input.existingIds,
    },
    t,
  );
  if (!checked.ok) throw new Error(checked.error);
  const value: ApiKeyAccountInput = checked.value;
  let account: Account;
  try {
    account = await call('account.add', {
      kind: 'api-key',
      id: value.id,
      label: value.label,
      provider: value.provider,
      apiKey: value.apiKey,
      ...(value.baseUrl === undefined ? {} : { baseUrl: value.baseUrl }),
    });
  } catch (error) {
    throw new Error(scrubSecret(errorMessage(error), value.apiKey));
  }
  try {
    const result = await call('account.test', { id: account.id });
    return {
      account,
      test:
        result.outcome === 'ok'
          ? { ok: true }
          : { ok: false, error: scrubSecret(result.error, value.apiKey) },
    };
  } catch (error) {
    return { account, test: { ok: false, error: scrubSecret(errorMessage(error), value.apiKey) } };
  }
}

export async function addSubscriptionAccount(input: {
  readonly label: string;
  readonly engine: AccountEngineId;
  readonly existingIds: readonly string[];
}): Promise<Account> {
  const checked = validateSubscriptionAccount(
    { label: input.label, engine: input.engine, taken: input.existingIds },
    t,
  );
  if (!checked.ok) throw new Error(checked.error);
  const value = checked.value;
  return call('account.add', {
    kind: 'subscription',
    id: value.id,
    label: value.label,
    engine: value.engine,
  });
}

export async function removeAccount(id: string): Promise<void> {
  await call('account.remove', { id, key: key() });
}

export async function renameAccount(id: string, rawLabel: string): Promise<Account> {
  const checked = validateAccountLabel(rawLabel, t);
  if (!checked.ok) throw new Error(checked.error);
  return call('account.rename', { id, key: key(), label: checked.value });
}

export async function testAccount(id: string): Promise<Result<'account.test'>> {
  return call('account.test', { id });
}

async function primaryDeviceId(): Promise<string | null> {
  const { devices } = await call('device.list', {});
  return devices.find((device) => device.kind === 'primary' && !device.revoked)?.id ?? null;
}

export type SignInStart = {
  readonly accountId: string;
  readonly targetId: string;
  readonly engine: SignInEngineId | null;
  readonly variant: Extract<SignInVariant, 'code' | 'wait'>;
  readonly engineLabel: string;
  readonly apiKeyAllowed: boolean;
  readonly url: string;
  readonly userCode?: string;
  readonly signInId?: string;
};

export async function startAccountSignIn(account: Account): Promise<SignInStart> {
  let primary: string | null = null;
  if (account.kind === 'subscription' && account.engine !== 'claude') primary = await primaryDeviceId();
  const target = accountSignInTarget(account, primary, t);
  if (!target.ok) throw new Error(target.error);
  const result =
    target.engine === null
      ? await call('account.signIn', { id: target.targetId })
      : await call('account.signIn', { id: target.targetId, engine: target.engine });
  return {
    accountId: target.accountId,
    targetId: target.targetId,
    engine: target.engine,
    variant: target.variant,
    engineLabel: target.spec.label,
    apiKeyAllowed: target.spec.apiKey,
    url: result.url,
    ...(result.userCode === undefined ? {} : { userCode: result.userCode }),
    ...(result.signIn === undefined ? {} : { signInId: result.signIn }),
  };
}

export async function waitAccountSignIn(start: SignInStart): Promise<Result<'account.signIn.wait'>> {
  if (start.engine === null) throw new Error(t('account.error.noWait'));
  const spec = engineSpecOf(start.engine);
  if (spec?.signIn !== 'wait') throw new Error(t('account.error.noWait'));
  return call('account.signIn.wait', { id: start.targetId, engine: start.engine });
}

export async function submitAccountSignInCode(
  start: SignInStart,
  rawCode: string,
): Promise<Result<'account.signIn.code'>> {
  const checked = validateSignInCode(start.engine ?? 'claude', rawCode, t);
  if (!checked.ok) throw new Error(checked.error);
  try {
    return await (
      start.engine === null
        ? call('account.signIn.code', { id: start.targetId, code: checked.value })
        : call('account.signIn.code', { id: start.targetId, engine: start.engine, code: checked.value })
    );
  } catch (error) {
    throw new Error(scrubSignInCode(errorMessage(error), checked.value));
  }
}

export async function submitAccountSignInKey(
  start: Pick<SignInStart, 'targetId' | 'engine' | 'apiKeyAllowed'>,
  rawApiKey: string,
): Promise<Result<'account.signIn.key'>> {
  if (!start.apiKeyAllowed || start.engine === null) throw new Error(t('account.error.noApiKey'));
  const checked = validateSignInKey(rawApiKey, t);
  if (!checked.ok) throw new Error(checked.error);
  try {
    return await call('account.signIn.key', {
      id: start.targetId,
      engine: start.engine,
      apiKey: checked.value,
    });
  } catch (error) {
    throw new Error(scrubSecret(errorMessage(error), checked.value));
  }
}

export async function cancelAccountSignIn(start: Pick<SignInStart, 'targetId' | 'engine'>): Promise<void> {
  await (
    start.engine === null
      ? call('account.signIn.cancel', { id: start.targetId })
      : call('account.signIn.cancel', { id: start.targetId, engine: start.engine })
  );
}

export async function submitAccountSignInKeyForAccount(
  account: Account,
  rawApiKey: string,
): Promise<Result<'account.signIn.key'>> {
  if (account.kind !== 'subscription') throw new Error(t('account.error.noApiKey'));
  let primary: string | null = null;
  if (account.engine !== 'claude') primary = await primaryDeviceId();
  const target = accountSignInTarget(account, primary, t);
  if (!target.ok) throw new Error(target.error);
  return submitAccountSignInKey(
    { targetId: target.targetId, engine: target.engine, apiKeyAllowed: target.spec.apiKey },
    rawApiKey,
  );
}
