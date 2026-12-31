import { LogIn, Pencil, Plus, RefreshCw, Trash2 } from 'lucide-react-native';
import { useState } from 'react';
import { useT } from '../i18n';
import {
  addApiKeyAccount,
  addSubscriptionAccount,
  removeAccount,
  renameAccount,
  startAccountSignIn,
  submitAccountSignInKeyForAccount,
  testAccount,
} from '../lib/accountActions';
import {
  CHATGPT_ALTERNATIVE_PROVIDER,
  HTTP_PROVIDER_IDS,
  HTTP_PROVIDER_LABELS,
  accountProviderLabel,
  addableAccountEngines,
  engineSpecOf,
  type AccountEngineId,
  type HttpProviderId,
} from '../lib/accountForms';
import type { Loaded } from '../lib/server';
import type { Account, Result } from '../protocol';
import { ActionSheet, type Sheet } from './ActionSheet';
import { AccountSignInSheet, type SignInSession } from './AccountSignInSheet';
import { FormSheet, type FormConfig } from './FormSheet';
import { errorMessage } from './SettingsPage';
import { Card, LoadState, Row, StatusDot } from './SettingsUI';
import { useTheme, type Theme } from './theme';

function statusColor(status: Account['status'], t: Theme): string {
  if (status === 'ok' || status === 'signed-in') return t.success;
  if (status === 'unknown') return t.textTertiary;
  return t.danger;
}

function accountDetail(
  account: Account,
  tr: ReturnType<typeof useT>['t'],
  modelCount?: number,
): string {
  return [
    accountProviderLabel(account),
    tr(`account.status.${account.status}`),
    account.identity ? account.identity : null,
    modelCount !== undefined ? tr('settings.models.count', { count: modelCount }) : null,
  ]
    .filter(Boolean)
    .join(' · ');
}

export function AccountsSettings({
  accounts,
  models,
  onRefreshModels,
}: {
  accounts: Loaded<Result<'account.list'>>;
  models?: Loaded<Result<'model.list'>>;
  onRefreshModels?: () => void;
}) {
  const t = useTheme();
  const { t: tr } = useT();
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [form, setForm] = useState<FormConfig | null>(null);
  const [signIn, setSignIn] = useState<SignInSession | null>(null);
  const [busy, setBusy] = useState(false);

  const later = (next: Sheet) => setTimeout(() => setSheet(next), 320);
  const existingIds = () => (accounts.data?.accounts ?? []).map((account) => account.id);
  const modelCount = (id: string) =>
    models?.data?.accounts.find((entry) => entry.account === id)?.models.length;

  const modelCountLabel = (id: string) => {
    const count = modelCount(id);
    return count === undefined ? undefined : tr('settings.models.count', { count });
  };

  const openChatGptNote = () =>
    setSheet({
      title: tr('account.add.chatgptTitle'),
      message: tr('account.add.chatgptNote'),
      actions: [
        {
          label: tr('account.add.chatgptAlternative'),
          icon: Pencil,
          onPress: () => setTimeout(() => openApiKeyForm(CHATGPT_ALTERNATIVE_PROVIDER), 320),
        },
      ],
    });

  const beginSignIn = async (account: Account) => {
    setBusy(true);
    try {
      const start = await startAccountSignIn(account);
      setSignIn({ account, start });
    } catch (error) {
      later({ title: tr('account.signIn.failedTitle'), message: errorMessage(error), actions: [] });
    } finally {
      setBusy(false);
    }
  };

  const openApiKeyForm = (preset?: HttpProviderId) => {
    setForm({
      title: tr('account.add.kind.apiKey'),
      message: tr('account.add.kind.apiKeyDetail'),
      fields: [
        {
          kind: 'text',
          key: 'label',
          label: tr('account.add.label'),
          placeholder: tr('account.add.labelPlaceholder'),
          autoCapitalize: 'words',
        },
        {
          kind: 'choice',
          key: 'provider',
          label: tr('account.add.provider'),
          initial: preset ?? 'anthropic',
          options: HTTP_PROVIDER_IDS.map((provider) => ({
            value: provider,
            label:
              provider === 'openai-compatible'
                ? tr('account.add.openaiCompatible')
                : HTTP_PROVIDER_LABELS[provider],
          })),
        },
        {
          kind: 'secret',
          key: 'apiKey',
          label: tr('account.add.apiKey'),
          placeholder: tr('account.add.apiKeyPlaceholder'),
          hint: tr('account.add.apiKeyDescription'),
        },
        {
          kind: 'text',
          key: 'baseUrl',
          label: tr('account.add.baseUrl'),
          placeholder: tr('account.add.baseUrlPlaceholder'),
          hint: tr('account.add.baseUrlHint'),
          keyboardType: 'url',
        },
      ],
      submitLabel: tr('account.add.save'),
      onSubmit: async (values) => {
        try {
          const result = await addApiKeyAccount({
            label: values.label ?? '',
            provider: (values.provider ?? 'anthropic') as HttpProviderId,
            apiKey: values.apiKey ?? '',
            baseUrl: values.baseUrl ?? '',
            existingIds: existingIds(),
          });
          accounts.reload();
          later({
            title: tr('account.add.addedTitle'),
            message: result.test.ok
              ? result.account.label
              : tr('account.add.addedTestFailed', { error: result.test.error ?? '' }),
            actions: [],
          });
          return null;
        } catch (error) {
          return errorMessage(error);
        }
      },
    });
  };

  const openSubscriptionForm = (engine: AccountEngineId) => {
    const spec = engineSpecOf(engine);
    const detailKey =
      engine === 'claude'
        ? 'account.add.kind.claudeDetail'
        : engine === 'grok'
          ? 'account.add.kind.grokDetail'
          : 'account.add.kind.antigravityDetail';
    setForm({
      title: tr('account.add.title'),
      message: tr(detailKey),
      fields: [
        {
          kind: 'text',
          key: 'label',
          label: tr('account.add.label'),
          placeholder: spec?.label ?? tr('account.add.labelPlaceholder'),
          autoCapitalize: 'words',
        },
      ],
      submitLabel: tr('account.add.save'),
      onSubmit: async (values) => {
        try {
          const added = await addSubscriptionAccount({
            label: values.label ?? '',
            engine,
            existingIds: existingIds(),
          });
          accounts.reload();
          setTimeout(() => void beginSignIn(added), 360);
          return null;
        } catch (error) {
          return errorMessage(error);
        }
      },
    });
  };

  const openAddSheet = () =>
    setSheet({
      title: tr('account.add.title'),
      message: tr('account.add.kind'),
      actions: [
        { label: tr('account.add.kind.apiKey'), onPress: () => setTimeout(() => openApiKeyForm(), 320) },
        ...addableAccountEngines().map((spec) => ({
          label: spec.label,
          onPress: () => setTimeout(() => openSubscriptionForm(spec.id as AccountEngineId), 320),
        })),
        { label: tr('account.add.kind.chatgpt'), onPress: () => setTimeout(openChatGptNote, 320) },
      ],
    });

  const openKeyForm = (account: Account) => {
    const spec = account.kind === 'subscription' ? engineSpecOf(account.engine) : null;
    if (spec === null || !spec.apiKey) return;
    setForm({
      title: tr('account.signIn.keyTitle', { engine: spec.label }),
      message: tr('account.signIn.keyHint', { engine: spec.label }),
      fields: [
        {
          kind: 'secret',
          key: 'apiKey',
          label: tr('account.add.apiKey'),
          placeholder: tr('account.signIn.keyPlaceholder'),
        },
      ],
      submitLabel: tr('account.signIn.submitKey'),
      onSubmit: async (values) => {
        try {
          const result = await submitAccountSignInKeyForAccount(account, values.apiKey ?? '');
          if (result.outcome === 'ok') {
            accounts.reload();
            later({
              title: tr('account.signIn.doneTitle'),
              message: tr('account.signIn.keyDone', { engine: spec.label }),
              actions: [],
            });
            return null;
          }
          return result.error;
        } catch (error) {
          return errorMessage(error);
        }
      },
    });
  };

  const runTest = (account: Account) => {
    setBusy(true);
    void testAccount(account.id)
      .then(
        (result) => {
          accounts.reload();
          later(
            result.outcome === 'ok'
              ? { title: tr('account.test.okTitle'), message: tr('account.test.okBody', { name: account.label }), actions: [] }
              : { title: tr('account.test.failedTitle'), message: result.error, actions: [] },
          );
        },
        (error: unknown) => {
          later({ title: tr('account.test.failedTitle'), message: errorMessage(error), actions: [] });
        },
      )
      .finally(() => setBusy(false));
  };

  const openRenameForm = (account: Account) => {
    setForm({
      title: tr('account.rename.title', { name: account.label }),
      fields: [
        {
          kind: 'text',
          key: 'label',
          label: tr('account.add.label'),
          initial: account.label,
          placeholder: tr('account.rename.placeholder'),
        },
      ],
      submitLabel: tr('common.save'),
      onSubmit: async (values) => {
        try {
          await renameAccount(account.id, values.label ?? '');
          accounts.reload();
          return null;
        } catch (error) {
          return errorMessage(error);
        }
      },
    });
  };

  const confirmRemove = (account: Account) => {
    setSheet({
      title: tr('account.remove.title', { name: account.label }),
      message: tr('account.remove.body'),
      actions: [
        {
          label: tr('account.menu.remove'),
          icon: Trash2,
          destructive: true,
          onPress: () => {
            setBusy(true);
            void removeAccount(account.id)
              .then(() => {
                accounts.reload();
              }, (error: unknown) => {
                later({ title: tr('account.remove.failedTitle'), message: errorMessage(error), actions: [] });
              })
              .finally(() => setBusy(false));
          },
        },
      ],
    });
  };

  const openMenu = (account: Account) => {
    const spec = account.kind === 'subscription' ? engineSpecOf(account.engine) : null;
    const actions: Sheet['actions'] = [];
    if (account.kind === 'subscription') {
      actions.push({
        label: tr('account.menu.signIn'),
        icon: LogIn,
        onPress: () => void beginSignIn(account),
      });
      if (spec?.apiKey) {
        actions.push({
          label: tr('account.menu.useApiKey'),
          icon: Pencil,
          onPress: () => setTimeout(() => openKeyForm(account), 320),
        });
      }
    } else if (account.kind === 'chatgpt') {
      actions.push({
        label: tr('account.menu.signIn'),
        icon: LogIn,
        onPress: () => setTimeout(openChatGptNote, 320),
      });
    }
    actions.push({
      label: tr('account.menu.test'),
      icon: RefreshCw,
      onPress: () => runTest(account),
    });
    actions.push({
      label: tr('account.menu.rename'),
      icon: Pencil,
      onPress: () => setTimeout(() => openRenameForm(account), 320),
    });
    actions.push({
      label: tr('account.menu.remove'),
      icon: Trash2,
      destructive: true,
      onPress: () => setTimeout(() => confirmRemove(account), 320),
    });
    setSheet({
      title: account.label,
      message: accountDetail(account, tr, modelCount(account.id)),
      actions,
    });
  };

  const list = accounts.data?.accounts ?? [];

  return (
    <>
      {list.length > 0 ? (
        <Card title={tr('settings.accounts')}>
          {list.map((account) => (
            <Row
              key={account.id}
              label={account.label}
              detail={accountDetail(account, tr)}
              value={modelCountLabel(account.id)}
              right={<StatusDot color={statusColor(account.status, t)} />}
              onPress={busy ? undefined : () => openMenu(account)}
            />
          ))}
          <Row
            icon={Plus}
            tint={t.accentBlue}
            label={tr('settings.accounts.add')}
            chevron={false}
            onPress={busy ? undefined : openAddSheet}
          />
          {onRefreshModels ? (
            <Row
              icon={RefreshCw}
              tint={t.accentBlue}
              label={tr('settings.models.refresh')}
              chevron={false}
              onPress={busy ? undefined : onRefreshModels}
            />
          ) : null}
        </Card>
      ) : (
        <Card title={tr('settings.accounts')}>
          <Row
            icon={Plus}
            tint={t.accentBlue}
            label={tr('settings.accounts.add')}
            chevron={false}
            onPress={busy ? undefined : openAddSheet}
          />
        </Card>
      )}
      <LoadState
        loading={accounts.loading && !accounts.data}
        error={accounts.error && tr('settings.loadFailed', { message: accounts.error })}
        empty={accounts.data?.accounts.length === 0 && tr('settings.accounts.empty')}
        onRetry={accounts.reload}
        retryLabel={tr('common.retry')}
      />
      <ActionSheet sheet={sheet} onClose={() => setSheet(null)} />
      <FormSheet form={form} onClose={() => setForm(null)} />
      {signIn ? (
        <AccountSignInSheet
          session={signIn}
          onClose={(result) => {
            const engineLabel = signIn.start.engineLabel;
            setSignIn(null);
            if (result === 'ok') {
              accounts.reload();
              later({
                title: tr('account.signIn.doneTitle'),
                message: tr('account.signIn.doneBody', { engine: engineLabel }),
                actions: [],
              });
            }
          }}
        />
      ) : null}
    </>
  );
}
