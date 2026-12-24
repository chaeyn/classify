import { router, useFocusEffect } from 'expo-router';
import { ChevronDown, ChevronUp, Trash2 } from 'lucide-react-native';
import { useCallback, useState } from 'react';
import { useT } from '../i18n';
import {
  orderWebSearch,
  removeWebSearchProvider,
  setWebSearchGoogle,
  setWebSearchKey,
  setWebSearchSearxng,
} from '../lib/settingsWrites';
import {
  WEB_SEARCH_KEY_PROVIDER_NAMES,
  WEB_SEARCH_NAMES,
  addableWebSearchProviders,
  moveProvider,
  type WebSearchProviderId,
} from '../lib/settingsForms';
import { useServer } from '../lib/server';
import { ActionSheet, type Sheet } from './ActionSheet';
import { FormSheet, type FormConfig } from './FormSheet';
import { SettingsPage, errorMessage } from './SettingsPage';
import { Card, LoadState, Row, StatusDot } from './SettingsUI';
import { useTheme } from './theme';
import type { WebSearchProviderName } from '../protocol';

export function WebSearchSettings() {
  const t = useTheme();
  const { t: tr } = useT();
  const state = useServer('websearch.get', {});
  const accounts = useServer('account.list', {});
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [form, setForm] = useState<FormConfig | null>(null);
  const [busy, setBusy] = useState(false);

  useFocusEffect(
    useCallback(() => {
      accounts.reload();
    }, [accounts.reload]),
  );

  const later = (next: Sheet) => setTimeout(() => setSheet(next), 320);
  const fail = (error: unknown) => later({ title: tr('websearch.failed', { error: errorMessage(error) }), actions: [] });
  const providers = state.data?.providers ?? [];
  const names = providers.map((provider) => provider.provider);
  const addable = addableWebSearchProviders(names);
  const googleAccounts = (accounts.data?.accounts ?? [])
    .filter((account) => account.kind === 'api-key' && account.provider === 'google')
    .map((account) => ({ id: account.id, label: account.label }));

  const apply = (result: Parameters<typeof state.set>[0]) => {
    state.set(result);
  };

  const move = (provider: WebSearchProviderName, delta: -1 | 1) => {
    const index = names.indexOf(provider);
    const next = moveProvider(names, index, delta);
    if (next === null) return;
    setBusy(true);
    void orderWebSearch(next as WebSearchProviderName[])
      .then((result) => {
        apply(result);
      }, fail)
      .finally(() => setBusy(false));
  };

  const remove = (provider: WebSearchProviderName) => {
    setBusy(true);
    void removeWebSearchProvider(provider)
      .then((result) => {
        apply(result);
      }, fail)
      .finally(() => setBusy(false));
  };

  const openProvider = (provider: WebSearchProviderName, index: number) => {
    const name = WEB_SEARCH_NAMES[provider];
    setSheet({
      title: name,
      message: providers.find((item) => item.provider === provider)?.ready === false ? tr('websearch.notSet') : null,
      actions: [
        ...(index > 0
          ? [{ label: tr('websearch.menu.up'), icon: ChevronUp, onPress: () => move(provider, -1) }]
          : []),
        ...(index < providers.length - 1
          ? [{ label: tr('websearch.menu.down'), icon: ChevronDown, onPress: () => move(provider, 1) }]
          : []),
        {
          label: tr('websearch.menu.remove'),
          icon: Trash2,
          destructive: true,
          onPress: () =>
            later({
              title: tr('websearch.removeTitle', { name }),
              message: tr('websearch.removeBody'),
              actions: [
                {
                  label: tr('websearch.menu.remove'),
                  icon: Trash2,
                  destructive: true,
                  onPress: () => remove(provider),
                },
              ],
            }),
        },
      ],
    });
  };

  const openAdd = (provider: WebSearchProviderId) => {
    if (provider === 'google') {
      if (googleAccounts.length === 0) {
        later({
          title: tr('websearch.googleAccount'),
          message: tr('websearch.googleNone'),
          actions: [
            {
              label: tr('websearch.googleOpenModels'),
              onPress: () => router.push({ pathname: '/settings/[section]', params: { section: 'models' } }),
            },
          ],
        });
        return;
      }
      later({
        title: tr('websearch.googleAccount'),
        message: tr('websearch.googlePick'),
        actions: googleAccounts.map((account) => ({
          label: account.label,
          onPress: () => {
            setBusy(true);
            void setWebSearchGoogle(account.id)
              .then(apply, fail)
              .finally(() => setBusy(false));
          },
        })),
      });
      return;
    }
    const name = WEB_SEARCH_NAMES[provider];
    if (provider === 'searxng') {
      setForm({
        title: tr('websearch.addTitle'),
        message: name,
        fields: [
          {
            kind: 'text',
            key: 'baseUrl',
            label: tr('websearch.baseUrl'),
            placeholder: tr('websearch.baseUrlPlaceholder'),
            hint: tr('websearch.jsonNote'),
            keyboardType: 'url',
          },
          {
            kind: 'secret',
            key: 'token',
            label: tr('websearch.token'),
            placeholder: tr('websearch.keyPlaceholder'),
          },
        ],
        submitLabel: tr('common.save'),
        onSubmit: async (values) => {
          try {
            apply(await setWebSearchSearxng(values.baseUrl ?? '', values.token ?? ''));
            return null;
          } catch (error) {
            return errorMessage(error);
          }
        },
      });
      return;
    }
    if (!(WEB_SEARCH_KEY_PROVIDER_NAMES as readonly string[]).includes(provider)) return;
    setForm({
      title: tr('websearch.addTitle'),
      message: name,
      fields: [
        {
          kind: 'secret',
          key: 'apiKey',
          label: tr('websearch.keyLabel', { name }),
          placeholder: tr('websearch.keyPlaceholder'),
        },
      ],
      submitLabel: tr('common.save'),
      onSubmit: async (values) => {
        try {
          apply(await setWebSearchKey(provider as 'exa' | 'brave' | 'tavily', values.apiKey ?? ''));
          return null;
        } catch (error) {
          return errorMessage(error);
        }
      },
    });
  };

  return (
    <SettingsPage onRefresh={() => (state.reload(), accounts.reload())}>
      {state.data ? (
        <Card
          title={tr('websearch.providers')}
          footer={
            providers.length > 0
              ? `${tr('websearch.hint')} ${tr('websearch.order')}`
              : tr('websearch.hint')
          }
        >
          {providers.length === 0 ? (
            <Row label={tr('websearch.empty')} chevron={false} />
          ) : (
            providers.map((p, index) => (
              <Row
                key={p.provider}
                label={WEB_SEARCH_NAMES[p.provider]}
                detail={p.ready ? tr('websearch.usage', { today: p.today, month: p.month }) : tr('websearch.notSet')}
                value={p.last4 ? `•••• ${p.last4}` : null}
                mono
                right={<StatusDot color={p.ready ? t.success : t.textTertiary} />}
                onPress={busy ? undefined : () => openProvider(p.provider, index)}
              />
            ))
          )}
        </Card>
      ) : null}
      <LoadState
        loading={state.loading && !state.data}
        error={state.error && tr('websearch.loadFailed', { error: state.error })}
        onRetry={state.reload}
        retryLabel={tr('common.retry')}
      />
      {addable.length > 0 ? (
        <Card title={tr('websearch.add')}>
          {addable.map((provider) => {
            const name = WEB_SEARCH_NAMES[provider];
            const needsKey = provider === 'google' && googleAccounts.length === 0;
            return (
              <Row
                key={provider}
                label={name}
                detail={tr(needsKey ? 'websearch.googleNone' : `websearch.about.${provider}`)}
                onPress={busy ? undefined : () => openAdd(provider)}
              />
            );
          })}
        </Card>
      ) : null}
      <ActionSheet sheet={sheet} onClose={() => setSheet(null)} />
      <FormSheet form={form} onClose={() => setForm(null)} />
    </SettingsPage>
  );
}
