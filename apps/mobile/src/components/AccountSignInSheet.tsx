import { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Linking,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useT } from '../i18n';
import {
  cancelAccountSignIn,
  submitAccountSignInCode,
  waitAccountSignIn,
  type SignInStart,
} from '../lib/accountActions';
import type { Account } from '../protocol';
import { Button } from './Button';
import { Text } from './Text';
import { radius, useTheme } from './theme';

export type SignInSession = { readonly account: Account; readonly start: SignInStart };

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function AccountSignInSheet({
  session,
  onClose,
}: {
  session: SignInSession;
  onClose: (result: 'ok' | 'cancel') => void;
}) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const { t: tr } = useT();
  const { start } = session;
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [codeError, setCodeError] = useState<string | null>(null);
  const [waitError, setWaitError] = useState<string | null>(null);
  const [waiting, setWaiting] = useState(start.variant === 'wait');
  const closeRef = useRef(onClose);
  const cancelling = useRef(false);

  useEffect(() => {
    closeRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (start.variant !== 'wait') return;
    let live = true;
    setWaitError(null);
    setWaiting(true);
    void (async () => {
      while (live) {
        try {
          const result = await waitAccountSignIn(start);
          if (!live) return;
          if (result.outcome === 'ok') {
            setWaiting(false);
            closeRef.current('ok');
            return;
          }
          if (result.outcome === 'failed') {
            setWaiting(false);
            setWaitError(result.error || tr('account.signIn.failedTitle'));
            return;
          }
        } catch (error) {
          if (!live) return;
          setWaiting(false);
          setWaitError(error instanceof Error ? error.message : String(error));
          return;
        }
        await delay(1000);
      }
    })();
    return () => {
      live = false;
    };
  }, [start, tr]);

  const cancel = () => {
    if (cancelling.current) return;
    cancelling.current = true;
    void cancelAccountSignIn(start)
      .catch(() => undefined)
      .finally(() => closeRef.current('cancel'));
  };

  const submitCode = async () => {
    if (busy) return;
    const submitted = code;
    setCode('');
    setBusy(true);
    setCodeError(null);
    try {
      const result = await submitAccountSignInCode(start, submitted);
      if (result.outcome === 'ok') {
        closeRef.current('ok');
        return;
      }
      setCodeError(result.error);
    } catch (error) {
      setCodeError(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const jsonCode = start.engine === 'auggie';
  const urlCode = start.engine === 'antigravity';
  const prompt = jsonCode
    ? tr('account.signIn.codeJsonPrompt')
    : urlCode
      ? tr('account.signIn.codeUrlPrompt')
      : tr('account.signIn.codePrompt');
  const placeholder = jsonCode
    ? tr('account.signIn.codeJsonPlaceholder')
    : urlCode
      ? tr('account.signIn.codeUrlPlaceholder')
      : tr('account.signIn.codePlaceholder');

  return (
    <Modal visible transparent animationType="fade" onRequestClose={cancel} statusBarTranslucent>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.keyboard}>
        <Pressable style={[StyleSheet.absoluteFill, styles.scrim]} onPress={cancel} accessibilityLabel={tr('common.close')} />
        <View
          style={[
            styles.card,
            { backgroundColor: t.elevated, borderColor: t.border, paddingBottom: Math.max(insets.bottom, 16) },
          ]}
        >
          <Text variant="headline" weight="semibold" style={{ textAlign: 'center' }}>
            {tr('account.signIn.title', { engine: start.engineLabel })}
          </Text>
          <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
            <Pressable
              onPress={() => void Linking.openURL(start.url).catch(() => undefined)}
              style={({ pressed }) => [styles.urlButton, { backgroundColor: t.cardInset }, pressed && { opacity: 0.75 }]}
            >
              <Text variant="callout" weight="semibold" style={{ color: t.accentBlue, textAlign: 'center' }}>
                {tr('account.signIn.openPage')}
              </Text>
              <Text variant="footnote" tone="tertiary" numberOfLines={2} style={{ textAlign: 'center' }}>
                {start.url}
              </Text>
            </Pressable>
            {start.userCode ? (
              <View style={{ gap: 4, alignItems: 'center' }}>
                <Text variant="footnote" weight="semibold" tone="tertiary">
                  {tr('account.signIn.userCode')}
                </Text>
                <Text variant="title3" weight="mono" selectable>
                  {start.userCode}
                </Text>
              </View>
            ) : null}
            {start.variant === 'wait' ? (
              <View style={{ alignItems: 'center', gap: 10 }}>
                {waiting ? (
                  <>
                    <ActivityIndicator color={t.textTertiary} />
                    <Text variant="subhead" tone="secondary" style={{ textAlign: 'center' }}>
                      {tr('account.signIn.waiting')}
                    </Text>
                  </>
                ) : null}
                {waitError ? (
                  <Text variant="subhead" tone="danger" style={{ textAlign: 'center' }}>
                    {waitError}
                  </Text>
                ) : null}
              </View>
            ) : (
              <View style={{ gap: 10 }}>
                <Text variant="subhead" tone="secondary" style={{ textAlign: 'center' }}>
                  {prompt}
                </Text>
                <TextInput
                  value={code}
                  onChangeText={(value) => {
                    setCode(value);
                    setCodeError(null);
                  }}
                  placeholder={placeholder}
                  placeholderTextColor={t.textTertiary}
                  autoCapitalize="none"
                  autoCorrect={false}
                  editable={!busy}
                  multiline={jsonCode}
                  style={[
                    styles.input,
                    jsonCode && styles.multiline,
                    { color: t.text, backgroundColor: t.cardInset },
                  ]}
                />
                {codeError ? (
                  <Text variant="footnote" tone="danger" style={{ textAlign: 'center' }}>
                    {codeError}
                  </Text>
                ) : null}
                <Button
                  title={tr('account.signIn.submitCode')}
                  onPress={() => void submitCode()}
                  busy={busy}
                  disabled={code.trim() === ''}
                />
              </View>
            )}
          </ScrollView>
          <Pressable onPress={cancel} style={({ pressed }) => [styles.cancel, pressed && { opacity: 0.7 }]}>
            <Text variant="callout" weight="semibold">
              {tr('account.signIn.cancel')}
            </Text>
          </Pressable>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  keyboard: { flex: 1, justifyContent: 'flex-end' },
  scrim: { backgroundColor: 'rgba(0,0,0,0.45)' },
  card: {
    marginHorizontal: 12,
    borderRadius: radius.card + 8,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 18,
    paddingTop: 20,
    gap: 12,
    maxHeight: '88%',
  },
  body: { gap: 14, paddingVertical: 4 },
  urlButton: { borderRadius: radius.lg, paddingHorizontal: 14, paddingVertical: 12, gap: 4 },
  input: { minHeight: 46, borderRadius: radius.lg, paddingHorizontal: 14, paddingVertical: 10, fontSize: 17 },
  multiline: { minHeight: 110, textAlignVertical: 'top' },
  cancel: { height: 46, alignItems: 'center', justifyContent: 'center' },
});
