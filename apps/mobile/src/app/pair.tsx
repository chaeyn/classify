import { useT } from '../i18n';
import { router } from 'expo-router';
import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { BotAvatar } from '../avatar/BotAvatar';
import { Button } from '../components/Button';
import { Group, InputRow } from '../components/Grouped';
import { Text } from '../components/Text';
import { useTheme } from '../components/theme';
import { pair } from '../lib/store';

export default function Pair() {
  const t = useTheme();
  const { t: tr } = useT();
  const [url, setUrl] = useState('wss://');
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [accessId, setAccessId] = useState('');
  const [accessSecret, setAccessSecret] = useState('');
  const [showAccess, setShowAccess] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    setError(null);
    const address = url.trim().replace(/\/+$/, '');
    if (!/^wss?:\/\/.+/.test(address)) {
      setError(tr('pair.badAddress'));
      return;
    }
    if (!name.trim()) {
      setError(tr('pair.nameRequired'));
      return;
    }
    const headers =
      accessId && accessSecret ? { 'CF-Access-Client-Id': accessId.trim(), 'CF-Access-Client-Secret': accessSecret.trim() } : undefined;
    setBusy(true);
    const failure = await pair({ url: address, code: code.trim(), name: name.trim(), headers });
    setBusy(false);
    if (failure) setError(failure);
    else router.replace('/');
  };

  return (
    <View style={{ flex: 1, backgroundColor: t.pane }}>
      <ScrollView
        contentContainerStyle={styles.body}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="interactive"

        automaticallyAdjustKeyboardInsets
      >
        <View style={styles.hero}>
          <BotAvatar botId="maru" appearance={{ avatar: 'cloud', color: '#66CDF9' }} size={84} />
          <Text variant="title2" weight="bold">
            {tr('pair.heading')}
          </Text>
          <Text variant="subhead" tone="secondary" style={{ textAlign: 'center' }}>
            {tr('pair.instructions')}
          </Text>
          <View style={[styles.code, { backgroundColor: t.grouped }]}>
            <Text variant="footnote" weight="mono">
              {`classify device pair "${name.trim() || 'iPhone'}"`}
            </Text>
          </View>
        </View>

        <Group footer={tr('pair.footer')}>
          <InputRow label={tr('pair.name')} value={name} onChangeText={setName} placeholder={tr('pair.namePlaceholder')} autoCapitalize="words" />
          <InputRow label={tr('pair.address')} value={url} onChangeText={setUrl} keyboardType="url" placeholder="wss://classify.example.com" />
          <InputRow label={tr('pair.code')} value={code} onChangeText={setCode} placeholder={tr('pair.codePlaceholder')} />
        </Group>

        <View style={{ height: 24 }} />
        {showAccess ? (
          <Group header={tr('pair.access')}>
            <InputRow label="Client Id" value={accessId} onChangeText={setAccessId} />
            <InputRow label="Secret" value={accessSecret} onChangeText={setAccessSecret} secureTextEntry />
          </Group>
        ) : (
          <Pressable onPress={() => setShowAccess(true)} style={{ alignSelf: 'center', padding: 6 }}>
            <Text variant="subhead" tone="tertiary">
              {tr('pair.accessToggle')}
            </Text>
          </Pressable>
        )}

        {error && (
          <Text variant="subhead" tone="danger" style={{ marginTop: 20, textAlign: 'center' }}>
            {error}
          </Text>
        )}

        <View style={{ marginTop: 28 }}>
          <Button title={tr('pair.connect')} onPress={submit} busy={busy} disabled={!code.trim() || !name.trim()} />
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  body: { padding: 20, paddingBottom: 40 },
  hero: { alignItems: 'center', gap: 10, marginTop: 8, marginBottom: 32 },
  code: { borderRadius: 8, paddingHorizontal: 12, paddingVertical: 7, marginTop: 4 },
});
