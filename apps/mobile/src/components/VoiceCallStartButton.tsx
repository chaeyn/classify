import { Phone } from 'lucide-react-native';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { useT } from '../i18n';
import { useClassify } from '../lib/store';
import {
  endVoiceCall,
  startVoiceCall,
  useVoiceCall,
  useVoiceCallStartAvailable,
} from '../lib/voiceCallRuntime';
import { Button } from './Button';
import { ChatSheet } from './ChatSheet';
import { useTheme } from './theme';

export function VoiceCallStartButton({ conversationId }: { conversationId: string }) {
  const t = useTheme();
  const { t: tr } = useT();
  const available = useVoiceCallStartAvailable(conversationId);
  const snapshot = useVoiceCall();
  const bots = useClassify((state) => state.bots);
  const [askSwitch, setAskSwitch] = useState(false);
  if (!available) return null;
  const call = snapshot.call;
  const busy =
    call !== null && (snapshot.state.phase !== 'idle' || snapshot.state.failure !== null);
  if (busy && call?.conversation === conversationId) return null;
  const otherName = call
    ? bots[call.botId]?.name?.trim() || tr('voice.call.yourBot')
    : tr('voice.call.yourBot');
  return (
    <>
      <Pressable
        onPress={() => {
          if (busy) setAskSwitch(true);
          else void startVoiceCall(conversationId);
        }}
        accessibilityRole="button"
        accessibilityLabel={tr('voice.call.start')}
        style={({ pressed }) => [styles.button, { opacity: pressed ? 0.6 : 1 }]}
      >
        <Phone size={20} color={t.textSecondary} strokeWidth={2} />
      </Pressable>
      <ChatSheet
        visible={askSwitch}
        title={tr('voice.call.switch.title')}
        hint={tr('voice.call.switch.description', { name: otherName })}
        onClose={() => setAskSwitch(false)}
      >
        <View style={styles.actions}>
          <View style={styles.flex}>
            <Button
              title={tr('common.cancel')}
              kind="secondary"
              onPress={() => setAskSwitch(false)}
            />
          </View>
          <View style={styles.flex}>
            <Button
              title={tr('voice.call.switch.confirm')}
              kind="danger"
              onPress={() => {
                setAskSwitch(false);
                void (async () => {
                  await endVoiceCall();
                  await startVoiceCall(conversationId);
                })();
              }}
            />
          </View>
        </View>
      </ChatSheet>
    </>
  );
}

const styles = StyleSheet.create({
  button: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: 'center',
    justifyContent: 'center',
  },
  actions: {
    flexDirection: 'row',
    gap: 8,
    padding: 16,
    paddingTop: 12,
  },
  flex: { flex: 1 },
});
