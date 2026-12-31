import { useT } from '../i18n';
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { BotAvatar } from '../avatar/BotAvatar';
import { Button } from '../components/Button';
import { Group, InputRow, ValueRow } from '../components/Grouped';
import { QrScannerSheet } from '../components/QrScannerSheet';
import { Text } from '../components/Text';
import { useTheme } from '../components/theme';
import { handlePairLink } from '../lib/pairIntake';
import { subscribePairSession, type PairSession } from '../lib/pairSession';
import { pair } from '../lib/store';

export default function Pair() {
  const t = useTheme();
  const { t: tr } = useT();
  const [url, setUrl] = useState('wss://');
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [fromLink, setFromLink] = useState(false);
  const [accessId, setAccessId] = useState('');
  const [accessSecret, setAccessSecret] = useState('');
  const [showAccess, setShowAccess] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [scanning, setScanning] = useState(false);

  useFocusEffect(
    useCallback(() => {
      return () => setScanning(false);
    }, []),
  );

  const connect = useCallback(
    async (input: { url: string; code: string; name: string }) => {
      setError(null);
      const address = input.url.trim().replace(/\/+$/, '');
      if (!/^wss?:\/\/.+/.test(address)) {
        setError(tr('pair.badAddress'));
        return;
      }
      if (!input.name.trim()) {
        setError(tr('pair.nameRequired'));
        return;
      }
      const headers =
        accessId && accessSecret
          ? { 'CF-Access-Client-Id': accessId.trim(), 'CF-Access-Client-Secret': accessSecret.trim() }
          : undefined;
      setBusy(true);
      try {
        const failure = await pair({ url: address, code: input.code.trim(), name: input.name.trim(), headers });
        if (failure) setError(failure);
        else router.replace('/');
      } catch {
        setError(tr('pair.error.device'));
      } finally {
        setBusy(false);
      }
    },
    [accessId, accessSecret, tr],
  );

  const applySession = useCallback(
    (session: PairSession) => {
      if (session.kind === 'invalid') {
        setError(tr('pair.invalidLink'));
        return;
      }
      setFromLink(true);
      setName(session.name);
      if (session.kind === 'key') {
        setError(tr('pair.keyNeedsConnect'));
        return;
      }
      setUrl(session.address);
      setCode(session.code);
      void connect({ url: session.address, code: session.code, name: session.name });
    },
    [connect, tr],
  );

  useEffect(() => subscribePairSession(applySession), [applySession]);

  const submit = () => void connect({ url, code, name });

  return (
    <View style={{ flex: 1, backgroundColor: t.pane }}>
      <ScrollView
        contentContainerStyle={styles.body}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="interactive"
        automaticallyAdjustKeyboardInsets
      >
        <View style={styles.hero}>
          <BotAvatar botId="classify" appearance={{ avatar: 'cloud', color: '#66CDF9' }} size={84} />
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

        <Button title={tr('pair.scan')} onPress={() => setScanning(true)} disabled={busy} />
        <Text variant="footnote" tone="tertiary" style={styles.orManual}>
          {tr('pair.orManual')}
        </Text>

        <Group footer={tr('pair.footer')}>
          {fromLink ? (
            <ValueRow label={tr('pair.name')} value={name} />
          ) : (
            <InputRow
              label={tr('pair.name')}
              value={name}
              onChangeText={setName}
              placeholder={tr('pair.namePlaceholder')}
              autoCapitalize="words"
            />
          )}
          <InputRow
            label={tr('pair.address')}
            value={url}
            onChangeText={setUrl}
            keyboardType="url"
            placeholder="wss://classify.example.com"
          />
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
      {scanning ? (
        <QrScannerSheet
          onClose={() => setScanning(false)}
          onScan={(payload) => handlePairLink(payload, { navigate: false })}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  body: { padding: 20, paddingBottom: 40 },
  hero: { alignItems: 'center', gap: 10, marginTop: 8, marginBottom: 24 },
  code: { borderRadius: 8, paddingHorizontal: 12, paddingVertical: 7, marginTop: 4 },
  orManual: { textAlign: 'center', marginTop: 10, marginBottom: 14 },
});
