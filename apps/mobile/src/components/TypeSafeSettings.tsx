import { Pencil, RefreshCw, Trash2 } from 'lucide-react-native';
import { useState } from 'react';
import { useT } from '../i18n';
import { useServer } from '../lib/server';
import { removeTypesafe, setTypesafeKey, testTypesafe } from '../lib/settingsWrites';
import { typesafeView, type SettingsTone } from '../lib/settingsForms';
import { ActionSheet, type Sheet } from './ActionSheet';
import { FormSheet, type FormConfig } from './FormSheet';
import { SettingsPage, errorMessage } from './SettingsPage';
import { Card, LoadState, Row, StatusDot } from './SettingsUI';
import { useTheme, type Theme } from './theme';

function toneColor(tone: SettingsTone, t: Theme): string {
  if (tone === 'success') return t.success;
  if (tone === 'danger') return t.danger;
  if (tone === 'warning') return t.warn;
  return t.textTertiary;
}

export function TypeSafeSettings() {
  const t = useTheme();
  const { t: tr } = useT();
  const state = useServer('typesafe.get', {});
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [form, setForm] = useState<FormConfig | null>(null);
  const [testing, setTesting] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [works, setWorks] = useState(false);

  const later = (next: Sheet) => setTimeout(() => setSheet(next), 320);
  const fail = (error: unknown) => later({ title: tr('typesafe.failed', { error: errorMessage(error) }), actions: [] });
  const view = typesafeView(state.data, tr);
  const busy = testing || removing;

  const openKeyForm = () => {
    const hasKey = view.hasKey;
    setForm({
      title: hasKey ? tr('typesafe.replaceLabel') : tr('typesafe.keyLabel'),
      message: tr('typesafe.description'),
      fields: [
        {
          kind: 'secret',
          key: 'apiKey',
          label: hasKey ? tr('typesafe.replaceLabel') : tr('typesafe.keyLabel'),
          placeholder: tr('typesafe.keyPlaceholder'),
        },
      ],
      submitLabel: tr('common.save'),
      onSubmit: async (values) => {
        try {
          const next = await setTypesafeKey(values.apiKey ?? '');
          state.set(next);
          setWorks(false);
          return null;
        } catch (error) {
          return errorMessage(error);
        }
      },
    });
  };

  const runTest = () => {
    setTesting(true);
    setWorks(false);
    void testTypesafe()
      .then((next) => {
        state.set(next);
        setWorks(next.status === 'set');
      }, fail)
      .finally(() => setTesting(false));
  };

  const remove = () => {
    setRemoving(true);
    void removeTypesafe()
      .then((next) => {
        state.set(next);
        setWorks(false);
      }, fail)
      .finally(() => setRemoving(false));
  };

  const confirmRemove = () =>
    setSheet({
      title: tr('typesafe.removeTitle'),
      message: tr('typesafe.removeBody'),
      actions: [{ label: tr('typesafe.remove'), icon: Trash2, destructive: true, onPress: remove }],
    });

  return (
    <SettingsPage onRefresh={state.reload}>
      {state.data ? (
        <Card title={tr('typesafe.key')} footer={tr('typesafe.description')}>
          <Row
            label={tr('typesafe.key')}
            detail={view.detail ?? (works ? tr('typesafe.works') : null)}
            value={view.label}
            right={<StatusDot color={toneColor(view.tone, t)} />}
          />
          <Row
            icon={Pencil}
            tint={t.accentBlue}
            label={view.hasKey ? tr('typesafe.replaceLabel') : tr('typesafe.keyLabel')}
            chevron={false}
            onPress={busy ? undefined : openKeyForm}
          />
          {view.hasKey ? (
            <Row
              icon={RefreshCw}
              tint="#30c95c"
              label={testing ? tr('typesafe.testing') : tr('typesafe.test')}
              chevron={false}
              onPress={busy ? undefined : runTest}
            />
          ) : null}
          {view.hasKey ? (
            <Row
              icon={Trash2}
              tint={t.danger}
              label={tr('typesafe.remove')}
              danger
              chevron={false}
              onPress={busy ? undefined : confirmRemove}
            />
          ) : null}
        </Card>
      ) : null}
      <LoadState
        loading={state.loading && !state.data}
        error={state.error && tr('typesafe.loadFailed', { error: state.error })}
        onRetry={state.reload}
        retryLabel={tr('common.retry')}
      />
      <ActionSheet sheet={sheet} onClose={() => setSheet(null)} />
      <FormSheet form={form} onClose={() => setForm(null)} />
    </SettingsPage>
  );
}
