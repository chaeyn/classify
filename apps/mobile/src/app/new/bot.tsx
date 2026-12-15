import { useState } from 'react';
import { ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { FloatingHeader, useHeaderSpace } from '../../components/FloatingHeader';
import { Field, PrimaryButton } from '../../components/FormUI';
import { Card, LoadState, Options } from '../../components/SettingsUI';
import { Text } from '../../components/Text';
import { useTheme } from '../../components/theme';
import { useT } from '../../i18n';
import { useServer } from '../../lib/server';
import { openFresh } from '../../lib/nav';
import { createBot } from '../../lib/store';

const BLANK = '__blank__';

export default function NewBot() {
  const t = useTheme();
  const { t: tr } = useT();
  const insets = useSafeAreaInsets();
  const top = useHeaderSpace();
  const templates = useServer('bot.templates', {});
  const [name, setName] = useState('');
  const [template, setTemplate] = useState<string>(BLANK);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const chosen = templates.data?.templates.find((x) => x.id === template) ?? null;
  const ready = name.trim().length > 0;

  const choose = (value: string) => {
    setTemplate(value);
    const next = templates.data?.templates.find((x) => x.id === value);
    const previous = chosen?.role ?? '';
    if (next && (!name.trim() || name === previous)) setName(next.role);
    if (!next && name === previous) setName('');
  };

  const create = async () => {
    if (!ready) return;
    setBusy(true);
    setError(null);
    try {
      const id = await createBot({ name: name.trim(), template: chosen?.id, role: chosen?.role });
      openFresh(id);
    } catch (e) {
      setError(tr('new.failed', { message: e instanceof Error ? e.message : String(e) }));
      setBusy(false);
    }
  };

  return (
    <View style={{ flex: 1, backgroundColor: t.pane }}>
      <ScrollView
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        automaticallyAdjustKeyboardInsets
        contentContainerStyle={{ paddingTop: top, paddingBottom: insets.bottom + 32, paddingHorizontal: 16, gap: 24 }}
      >
        <Card title={tr('new.botName')}>
          <Field value={name} onChange={setName} placeholder={tr('new.botNamePlaceholder')} />
        </Card>
        <Card title={tr('new.template')} footer={chosen ? chosen.description : tr('new.blankDetail')}>
          <Options
            value={template}
            options={[
              { value: BLANK, label: tr('new.blank') },
              ...(templates.data?.templates ?? []).map((x) => ({ value: x.id, label: x.role, detail: x.name !== x.role ? x.name : undefined })),
            ]}
            onChange={choose}
            busy={busy}
          />
        </Card>
        {!templates.data && (templates.loading || templates.error) ? (
          <LoadState loading={templates.loading} error={templates.error} onRetry={templates.reload} retryLabel={tr('common.retry')} />
        ) : null}
        {error ? (
          <Text variant="footnote" tone="danger" style={{ paddingHorizontal: 6 }}>
            {error}
          </Text>
        ) : null}
        <View style={{ gap: 10 }}>
          <PrimaryButton label={busy ? tr('new.creating') : tr('new.create')} onPress={() => void create()} disabled={!ready} busy={busy} />
          <Text variant="footnote" tone="tertiary" style={{ textAlign: 'center' }}>
            {tr('new.botNote')}
          </Text>
        </View>
      </ScrollView>
      <FloatingHeader title={tr('new.botTitle')} />
    </View>
  );
}
