import { router } from 'expo-router';
import { CircleAlert, FileText, Mic, MicOff, Phone, X } from 'lucide-react-native';
import { Pressable, StyleSheet, View } from 'react-native';
import { useT } from '../i18n';
import { useClassify } from '../lib/store';
import { useCallNow } from '../lib/useCallNow';
import {
  endVoiceCall,
  retryVoiceCall,
  setVoiceCallMuted,
  toggleVoiceCallTranscript,
  useVoiceCall,
} from '../lib/voiceCallRuntime';
import {
  formatVoiceCallElapsed,
  voiceCallBarLabelText,
  voiceCallElapsedMs,
  voiceCallFailureText,
  voiceCallFallbackText,
  voiceCallPhaseText,
  voiceCallTeamChipText,
  voiceCallTeamName,
  voiceCallView,
  voiceCallWaitingText,
} from '../lib/voiceCall';
import { Glass } from './Glass';
import { Text } from './Text';
import { radius, useTheme } from './theme';

export function VoiceCallBar({
  conversationId,
  stacked = false,
}: {
  conversationId: string;
  stacked?: boolean;
}) {
  const t = useTheme();
  const { t: tr } = useT();
  const { state, call, transcriptOpen } = useVoiceCall();
  const bots = useClassify((state) => state.bots);
  const callConversation = useClassify((state) =>
    call ? state.conversations[call.conversation] : undefined,
  );
  const live = state.phase !== 'idle' && state.failure === null;
  const now = useCallNow(live);
  if (!call || (state.phase === 'idle' && state.failure === null)) return null;
  const teamName = voiceCallTeamName(callConversation);
  const label = voiceCallBarLabelText(teamName);
  if (state.phase === 'idle' && state.failure !== null) {
    const failure = voiceCallFailureText(state.failure);
    return (
      <Glass
        style={[styles.bar, stacked && styles.stacked]}
        accessibilityLabel={tr(label.key, label.params)}
      >
        <View style={styles.failureMain}>
          <CircleAlert size={16} color={t.danger} />
          <Text
            variant="footnote"
            tone="danger"
            accessibilityLiveRegion="assertive"
            style={styles.flexText}
          >
            {tr(failure.key, failure.params)}
          </Text>
        </View>
        <View style={styles.actions}>
          <Pressable
            onPress={() => void retryVoiceCall()}
            accessibilityRole="button"
            accessibilityLabel={tr('voice.call.retry')}
            hitSlop={8}
            style={({ pressed }) => [styles.textButton, pressed && { opacity: 0.6 }]}
          >
            <Text variant="subhead" weight="semibold">
              {tr('voice.call.retry')}
            </Text>
          </Pressable>
          <Pressable
            onPress={() => void endVoiceCall()}
            accessibilityRole="button"
            accessibilityLabel={tr('voice.call.end')}
            hitSlop={8}
            style={({ pressed }) => [styles.textButton, pressed && { opacity: 0.6 }]}
          >
            <Text variant="subhead" tone="secondary">
              {tr('voice.call.end')}
            </Text>
          </Pressable>
        </View>
      </Glass>
    );
  }
  const view = voiceCallView(state);
  const elapsed = formatVoiceCallElapsed(voiceCallElapsedMs(state, now));
  const phase = voiceCallPhaseText(state);
  const otherChat = call.conversation !== conversationId;
  const botName = bots[call.botId]?.name?.trim();
  const returnLabel = botName
    ? tr('voice.call.returnTo', { name: botName })
    : tr('voice.call.return');
  const chip = voiceCallTeamChipText(teamName);
  return (
    <Glass
      style={[styles.bar, stacked && styles.stacked]}
      accessibilityLabel={tr(label.key, label.params)}
    >
      <View style={styles.main}>
        <View style={styles.statusRow}>
          <View
            style={[
              styles.dot,
              { backgroundColor: state.muted ? t.textTertiary : t.success },
            ]}
          />
          {view.timerVisible && (
            <Text
              variant="subhead"
              weight="semibold"
              accessibilityLabel={tr('voice.call.elapsed', { time: elapsed })}
              style={[styles.timer, { color: t.success }]}
            >
              {elapsed}
            </Text>
          )}
          <Text
            variant="footnote"
            tone="secondary"
            numberOfLines={1}
            accessibilityLiveRegion="polite"
            style={styles.phase}
          >
            {phase ? tr(phase.key, phase.params) : ''}
          </Text>
        </View>
        {chip && (
          <Text variant="caption" tone="secondary" numberOfLines={1} style={styles.line}>
            {tr(chip.key, chip.params)}
          </Text>
        )}
        {state.partial !== '' && (
          <Text variant="footnote" numberOfLines={1} style={styles.line}>
            {state.partial}
          </Text>
        )}
        {state.replyText !== undefined && state.replyText !== '' && (
          <Text variant="footnote" tone="secondary" numberOfLines={1} style={styles.line}>
            {state.replyText}
          </Text>
        )}
        {state.waitingFor !== null && (
          <Text variant="caption" tone="secondary" accessibilityLiveRegion="polite">
            {tr(voiceCallWaitingText(state.waitingFor).key)}
          </Text>
        )}
        {state.turnError !== null && (
          <Text variant="caption" tone="danger" accessibilityLiveRegion="assertive">
            {(() => {
              const error = voiceCallFailureText(state.turnError);
              return tr(error.key, error.params);
            })()}
          </Text>
        )}
        {state.fallback !== undefined && (
          <Text variant="caption" tone="secondary" accessibilityLiveRegion="polite">
            {tr(voiceCallFallbackText(state.fallback).key)}
          </Text>
        )}
      </View>
      <View style={styles.actions}>
        {otherChat && (
          <Pressable
            onPress={() => {
              router.push({ pathname: '/chat/[id]', params: { id: call.conversation } });
            }}
            accessibilityRole="button"
            accessibilityLabel={returnLabel}
            hitSlop={6}
            style={({ pressed }) => [
              styles.iconButton,
              { backgroundColor: t.active },
              pressed && { opacity: 0.6 },
            ]}
          >
            <Phone size={17} color={t.text} />
          </Pressable>
        )}
        <Pressable
          onPress={() => setVoiceCallMuted(!state.muted)}
          accessibilityRole="button"
          accessibilityLabel={tr(state.muted ? 'voice.call.unmute' : 'voice.call.mute')}
          accessibilityState={{ selected: state.muted }}
          hitSlop={6}
          style={({ pressed }) => [
            styles.iconButton,
            state.muted && { backgroundColor: t.active },
            pressed && { opacity: 0.6 },
          ]}
        >
          {state.muted ? (
            <MicOff size={17} color={t.textSecondary} />
          ) : (
            <Mic size={17} color={t.textSecondary} />
          )}
        </Pressable>
        <Pressable
          onPress={toggleVoiceCallTranscript}
          accessibilityRole="button"
          accessibilityLabel={tr(
            transcriptOpen ? 'voice.call.hideTranscript' : 'voice.call.showTranscript',
          )}
          accessibilityState={{ selected: transcriptOpen }}
          hitSlop={6}
          style={({ pressed }) => [
            styles.iconButton,
            transcriptOpen && { backgroundColor: t.active },
            pressed && { opacity: 0.6 },
          ]}
        >
          <FileText size={17} color={transcriptOpen ? t.text : t.textSecondary} />
        </Pressable>
        <Pressable
          onPress={() => void endVoiceCall()}
          accessibilityRole="button"
          accessibilityLabel={tr('voice.call.end')}
          hitSlop={6}
          style={({ pressed }) => [
            styles.iconButton,
            { backgroundColor: t.danger },
            pressed && { opacity: 0.75 },
          ]}
        >
          <X size={18} color="#ffffff" strokeWidth={2.4} />
        </Pressable>
      </View>
    </Glass>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderRadius: radius.composer,
    paddingLeft: 12,
    paddingRight: 8,
    paddingVertical: 8,
    minHeight: 52,
  },
  stacked: { marginBottom: 6 },
  main: { flex: 1, minWidth: 0, gap: 2 },
  statusRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  timer: { fontVariant: ['tabular-nums'] },
  phase: { flexShrink: 1 },
  line: { paddingRight: 4 },
  flexText: { flex: 1, minWidth: 0 },
  failureMain: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 8 },
  actions: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  iconButton: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  textButton: { paddingHorizontal: 8, paddingVertical: 6 },
});
