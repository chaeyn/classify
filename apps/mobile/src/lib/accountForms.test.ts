/// <reference types="node" />
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { en, ko } from '../i18n/messages.ts';
import type { T } from '../i18n';
import type { Account } from '../protocol';
import {
  CHATGPT_ALTERNATIVE_PROVIDER,
  accountProviderLabel,
  accountSignInTarget,
  addableAccountEngines,
  engineSpecOf,
  scrubSignInCode,
  slugAccountId,
  subscriptionAccountId,
  uniqueAccountId,
  validateAccountLabel,
  validateApiKeyAccount,
  validateSignInCode,
  validateSignInKey,
  validateSubscriptionAccount,
} from './accountForms.ts';

function translator(catalog: typeof en | typeof ko): T {
  return ((key: keyof typeof en, params?: Record<string, string | number>) => {
    const message = catalog[key];
    const text = typeof message === 'string' ? message : message.one;
    return text.replace(/\{(\w+)\}/g, (whole, name: string) =>
      params && name in params ? String(params[name]) : whole,
    );
  }) as T;
}

const trEn = translator(en);
const trKo = translator(ko);

test('slugAccountId builds protocol ids and falls back for non-latin labels', () => {
  assert.equal(slugAccountId('openai', 'Work Account'), 'openai-work-account');
  assert.equal(slugAccountId('anthropic', '  Claude   Max  '), 'anthropic-claude-max');
  assert.equal(slugAccountId('openai', '업무용', 1234), 'openai-ya');
  assert.equal(slugAccountId('openai', '', 1234), 'openai-ya');
  assert.match(slugAccountId('acc', '클로드', 1), /^[A-Za-z0-9][A-Za-z0-9._:-]*$/);
});

test('uniqueAccountId appends a suffix until the id is free', () => {
  assert.equal(uniqueAccountId('acc-work', []), 'acc-work');
  assert.equal(uniqueAccountId('acc-work', ['acc-work']), 'acc-work-2');
  assert.equal(uniqueAccountId('acc-work', ['acc-work', 'acc-work-2']), 'acc-work-3');
});

test('subscriptionAccountId uses the engine row id for device engines and a slug for Claude', () => {
  assert.equal(subscriptionAccountId('claude', 'Claude Max', []), 'acc-claude-max');
  assert.equal(subscriptionAccountId('claude', 'Claude Max', ['acc-claude-max']), 'acc-claude-max-2');
  assert.equal(subscriptionAccountId('grok', 'Grok', []), 'engine:grok');
  assert.equal(subscriptionAccountId('antigravity', 'Antigravity', []), 'engine:antigravity');
});

test('addable engines match the server account.add subscription support', () => {
  assert.deepEqual(
    addableAccountEngines().map((spec) => spec.id),
    ['claude', 'grok', 'antigravity'],
  );
  assert.equal(engineSpecOf('claude')?.signIn, 'code');
  assert.equal(engineSpecOf('grok')?.signIn, 'wait');
  assert.equal(engineSpecOf('grok')?.apiKey, true);
  assert.equal(engineSpecOf('antigravity')?.signIn, 'code');
  assert.equal(engineSpecOf('antigravity')?.codeAcceptsUrl, true);
  assert.equal(engineSpecOf('codex')?.signIn, 'wait');
  assert.equal(engineSpecOf('auggie')?.codeAcceptsJson, true);
  assert.equal(engineSpecOf('opencode')?.signIn, 'on-device');
  assert.equal(engineSpecOf('unknown'), null);
});

test('validateApiKeyAccount fills defaults, requires a base URL for compatible providers, and finds a free id', () => {
  const ok = validateApiKeyAccount(
    { label: '', provider: 'openai', apiKey: '  sk-test  ', baseUrl: '', taken: [] },
    trEn,
  );
  assert.deepEqual(ok, {
    ok: true,
    value: {
      id: 'openai-openai',
      label: 'OpenAI',
      provider: 'openai',
      apiKey: 'sk-test',
    },
  });
  const compatible = validateApiKeyAccount(
    {
      label: 'Work',
      provider: 'openai-compatible',
      apiKey: 'key',
      baseUrl: ' https://api.example.com/v1 ',
      taken: ['openai-compatible-work'],
    },
    trEn,
  );
  assert.deepEqual(compatible, {
    ok: true,
    value: {
      id: 'openai-compatible-work-2',
      label: 'Work',
      provider: 'openai-compatible',
      apiKey: 'key',
      baseUrl: 'https://api.example.com/v1',
    },
  });
  assert.deepEqual(
    validateApiKeyAccount({ label: 'Work', provider: 'openai-compatible', apiKey: 'key', baseUrl: '', taken: [] }, trEn),
    { ok: false, error: 'Enter a base URL for an OpenAI-compatible account.' },
  );
  assert.deepEqual(
    validateApiKeyAccount({ label: 'Work', provider: 'openai', apiKey: 'key', baseUrl: 'api.example.com', taken: [] }, trKo),
    { ok: false, error: '기본 주소는 http:// 또는 https://로 시작해야 합니다.' },
  );
  assert.deepEqual(
    validateApiKeyAccount({ label: 'Work', provider: 'openai', apiKey: '   ', baseUrl: '', taken: [] }, trKo),
    { ok: false, error: 'API 키를 입력하세요.' },
  );
});

test('validateSubscriptionAccount accepts addable engines and rejects others', () => {
  assert.deepEqual(validateSubscriptionAccount({ label: '', engine: 'claude', taken: [] }, trEn), {
    ok: true,
    value: { id: 'acc-claude', label: 'Claude', engine: 'claude' },
  });
  assert.deepEqual(validateSubscriptionAccount({ label: 'Grok', engine: 'grok', taken: [] }, trEn), {
    ok: true,
    value: { id: 'engine:grok', label: 'Grok', engine: 'grok' },
  });
  assert.equal(validateSubscriptionAccount({ label: 'Codex', engine: 'codex' as never, taken: [] }, trEn).ok, false);
});

test('validateAccountLabel trims and rejects empty labels', () => {
  assert.deepEqual(validateAccountLabel('  Backup  ', trEn), { ok: true, value: 'Backup' });
  assert.deepEqual(validateAccountLabel('  ', trKo), { ok: false, error: '계정 레이블을 입력하세요.' });
  assert.equal(validateAccountLabel('x'.repeat(201), trEn).ok, false);
});

function account(overrides: Partial<Account>): Account {
  return {
    kind: 'subscription',
    id: 'acc-claude',
    label: 'Claude Max',
    skipUntil: null,
    error: null,
    status: 'signed-in',
    engine: 'claude',
    ...overrides,
  } as Account;
}

test('accountSignInTarget uses the account id for Claude and the main device id for device engines', () => {
  const claude = accountSignInTarget(account({}), null, trEn);
  assert.equal(claude.ok, true);
  if (claude.ok) {
    assert.equal(claude.targetId, 'acc-claude');
    assert.equal(claude.engine, null);
    assert.equal(claude.variant, 'code');
  }
  const grok = accountSignInTarget(account({ id: 'engine:grok', engine: 'grok' }), 'dev-server', trEn);
  assert.equal(grok.ok, true);
  if (grok.ok) {
    assert.equal(grok.targetId, 'dev-server');
    assert.equal(grok.engine, 'grok');
    assert.equal(grok.variant, 'wait');
  }
  assert.deepEqual(accountSignInTarget(account({ id: 'engine:grok', engine: 'grok' }), null, trEn), {
    ok: false,
    error: 'The main device was not found on that server.',
  });
  const apiKey: Account = {
    kind: 'api-key',
    id: 'acc-openai',
    label: 'OpenAI',
    skipUntil: null,
    error: null,
    status: 'ok',
    provider: 'openai',
    baseUrl: null,
  };
  assert.deepEqual(accountSignInTarget(apiKey, 'dev-server', trEn), {
    ok: false,
    error: 'This account cannot sign in here.',
  });
  assert.equal(accountProviderLabel(apiKey), 'OpenAI');
  assert.equal(accountProviderLabel(account({})), 'Claude');
  assert.equal(CHATGPT_ALTERNATIVE_PROVIDER, 'openai');
});

test('validateSignInCode checks the shapes each engine pastes', () => {
  assert.deepEqual(validateSignInCode('claude', '  abcd1234  ', trEn), { ok: true, value: 'abcd1234' });
  assert.equal(validateSignInCode('claude', 'short', trEn).ok, false);
  assert.equal(validateSignInCode('auggie', '{"session":"abcdefgh"}', trEn).ok, true);
  assert.equal(validateSignInCode('auggie', 'not json', trEn).ok, false);
  assert.equal(validateSignInCode('antigravity', 'https://example.com/landing?code=abcdefgh', trEn).ok, true);
  assert.equal(validateSignInCode('antigravity', 'token', trEn).ok, false);
  assert.equal(validateSignInCode(null, 'ABCD-EFGH', trEn).ok, true);
  assert.equal(validateSignInCode(null, '   ', trEn).ok, false);
});

test('validateSignInKey trims and rejects empty or long keys', () => {
  assert.deepEqual(validateSignInKey('  xai-key  ', trEn), { ok: true, value: 'xai-key' });
  assert.equal(validateSignInKey('  ', trKo).ok, false);
  assert.equal(validateSignInKey('k'.repeat(4097), trEn).ok, false);
});

test('scrubSignInCode redacts the pasted code, URL code parameter, and JSON secrets', () => {
  assert.equal(scrubSignInCode('bad code abcd1234', 'abcd1234'), 'bad code [redacted]');
  assert.equal(
    scrubSignInCode('open https://x.test/a?code=abc%2Fdef&state=1 failed for abc/def', 'https://x.test/a?code=abc%2Fdef&state=1'),
    'open [redacted] failed for [redacted]',
  );
  assert.equal(
    scrubSignInCode('failed token=super-secret-value', '{"token":"super-secret-value"}'),
    'failed token=[redacted]',
  );
});
