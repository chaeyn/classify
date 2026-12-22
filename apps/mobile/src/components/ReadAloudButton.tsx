import { Square, Volume2 } from 'lucide-react-native';
import { useSyncExternalStore } from 'react';
import { ActivityIndicator, Pressable, StyleSheet } from 'react-native';
import { useT } from '../i18n';
import type { ReadAloud } from '../lib/readAloud';
import { replyPhase } from '../lib/readAloudMachine';
import { useTheme } from './theme';

export function ReadAloudButton({ reader, reply, text }: { reader: ReadAloud; reply: string; text: string }) {
  const t = useTheme();
  const { t: tr } = useT();
  const state = useSyncExternalStore(reader.subscribe, reader.getState, reader.getState);
  const phase = replyPhase(state, reply);
  const label = tr(phase === 'idle' ? 'chat.readAloud' : 'chat.stopReading');
  return (
    <Pressable
      onPress={() => reader.toggle(reply, text)}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ busy: phase === 'loading' }}
      hitSlop={8}
      style={({ pressed }) => [styles.button, pressed && { opacity: 0.6 }]}
    >
      {phase === 'loading' ? (
        <ActivityIndicator size="small" color={t.textSecondary} />
      ) : phase === 'playing' ? (
        <Square size={13} color={t.accentBlue} fill={t.accentBlue} />
      ) : (
        <Volume2 size={18} color={t.textSecondary} strokeWidth={2} />
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: { width: 32, height: 32, alignItems: 'center', justifyContent: 'center' },
});
