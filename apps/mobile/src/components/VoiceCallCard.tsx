import { router } from 'expo-router';
import { Check, Phone, User } from 'lucide-react-native';
import { useEffect, useState } from 'react';
import {
  AccessibilityInfo,
  Animated,
  Easing,
  Pressable,
  StyleSheet,
  View,
} from 'react-native';
import { BotAvatar } from '../avatar/BotAvatar';
import { useT } from '../i18n';
import { useClassify } from '../lib/store';
import { useCallNow } from '../lib/useCallNow';
import { useVoiceCall } from '../lib/voiceCallRuntime';
import {
  formatVoiceCallElapsed,
  voiceCallCardLabelText,
  voiceCallElapsedMs,
  voiceCallFailureText,
  voiceCallFallbackText,
  voiceCallPhaseText,
  voiceCallTeamContextText,
  voiceCallTeamName,
  voiceCallView,
  voiceCallWaitingText,
} from '../lib/voiceCall';
import { Text } from './Text';
import { radius, useTheme } from './theme';

const WAVE_DOTS = [3, 4, 5, 4, 3];

function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    let live = true;
    AccessibilityInfo.isReduceMotionEnabled()
      .then((value) => {
        if (live) setReduced(value);
      })
      .catch(() => undefined);
    const subscription = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduced);
    return () => {
      live = false;
      subscription.remove();
    };
  }, []);
  return reduced;
}

function CallWaveform({ tone, active }: { tone: 'bot' | 'user'; active: boolean }) {
  const t = useTheme();
  const reduced = useReducedMotion();
  const [values] = useState(() => WAVE_DOTS.map(() => new Animated.Value(1)));
  useEffect(() => {
    if (!active || reduced) {
      for (const value of values) {
        value.stopAnimation();
        value.setValue(1);
      }
      return;
    }
    for (const value of values) value.setValue(0);
    const loops = values.map((value, index) =>
      Animated.loop(
        Animated.sequence([
          Animated.delay(index * 120),
          Animated.timing(value, {
            toValue: 1,
            duration: 360,
            easing: Easing.inOut(Easing.ease),
            useNativeDriver: true,
          }),
          Animated.timing(value, {
            toValue: 0,
            duration: 360,
            easing: Easing.inOut(Easing.ease),
            useNativeDriver: true,
          }),
          Animated.delay((WAVE_DOTS.length - 1 - index) * 120),
        ]),
      ),
    );
    for (const loop of loops) loop.start();
    return () => {
      for (const loop of loops) loop.stop();
    };
  }, [active, reduced, values]);
  const color = tone === 'bot' ? t.success : t.warn;
  return (
    <View
      style={styles.wave}
      accessible={false}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      {values.map((value, index) => (
        <Animated.View
          key={index}
          style={{
            width: 3,
            alignItems: 'center',
            gap: 2,
            opacity: active ? 1 : 0.45,
            transform: [
              {
                scaleY: value.interpolate({
                  inputRange: [0, 1],
                  outputRange: active ? [0.55, 1] : [1, 1],
                }),
              },
            ],
          }}
        >
          {Array.from({ length: WAVE_DOTS[index] ?? 3 }, (_, dot) => (
            <View
              key={dot}
              style={{ width: 3, height: 3, borderRadius: 1.5, backgroundColor: color }}
            />
          ))}
        </Animated.View>
      ))}
    </View>
  );
}

export function VoiceCallCard({
  conversationId,
  top,
  bottom,
}: {
  conversationId: string;
  top: number;
  bottom: number;
}) {
  const t = useTheme();
  const { t: tr } = useT();
  const { state, call, transcriptOpen } = useVoiceCall();
  const bots = useClassify((store) => store.bots);
  const callConversation = useClassify((store) =>
    call ? store.conversations[call.conversation] : undefined,
  );
  const view = voiceCallView(state);
  const live = state.phase !== 'idle' && state.failure === null;
  const now = useCallNow(live);
  if (!call || view.kind === 'idle' || view.kind === 'failed') return null;
  const elapsed = formatVoiceCallElapsed(voiceCallElapsedMs(state, now));
  const bot = bots[call.botId];
  const name = bot?.name?.trim() || tr('voice.call.yourBot');
  const teamName = voiceCallTeamName(callConversation);
  const label = voiceCallCardLabelText(teamName);
  const teamContext = voiceCallTeamContextText(name, teamName);
  const otherChat = call.conversation !== conversationId;
  const returnLabel = bot?.name?.trim()
    ? tr('voice.call.returnTo', { name: name })
    : tr('voice.call.return');
  const hasBubbles =
    state.partial !== '' || (state.replyText !== undefined && state.replyText !== '');
  const phase = voiceCallPhaseText(state);
  return (
    <View style={[styles.layer, { top, bottom }]} pointerEvents="auto">
      <View
        style={[
          styles.card,
          { backgroundColor: t.elevated, borderColor: t.border, shadowColor: '#000' },
        ]}
        accessibilityLabel={tr(label.key, label.params)}
      >
        <View style={styles.participants}>
          <View style={styles.party}>
            <BotAvatar
              botId={call.botId}
              appearance={bot?.appearance}
              size={56}
            />
            <CallWaveform tone="bot" active={view.botActive} />
          </View>
          <View style={styles.party}>
            <View
              style={[
                styles.userAvatar,
                { backgroundColor: t.elevatedHover, borderColor: t.borderStrong },
              ]}
            >
              <User size={26} color={t.text} />
            </View>
            <CallWaveform tone="user" active={view.userActive} />
          </View>
        </View>
        {teamContext && (
          <Text variant="footnote" tone="secondary" style={styles.teamContext}>
            {tr(teamContext.key, teamContext.params)}
          </Text>
        )}
        <View style={styles.status}>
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
            variant="subhead"
            weight="medium"
            accessibilityLiveRegion="polite"
            style={styles.phase}
          >
            {phase ? tr(phase.key, phase.params) : ''}
          </Text>
        </View>
        {view.messaged && (
          <View style={[styles.step, { backgroundColor: t.active }]}>
            <Check size={14} color={t.success} />
            <Text
              variant="footnote"
              tone="secondary"
              accessibilityLiveRegion="polite"
              style={styles.flexText}
            >
              {tr('voice.call.messaged', { name })}
            </Text>
          </View>
        )}
        {state.waitingFor !== null && (
          <Text
            variant="footnote"
            tone="secondary"
            accessibilityLiveRegion="polite"
            style={styles.note}
          >
            {tr(voiceCallWaitingText(state.waitingFor).key)}
          </Text>
        )}
        {state.turnError !== null && (
          <Text
            variant="footnote"
            tone="danger"
            accessibilityLiveRegion="assertive"
            style={styles.note}
          >
            {(() => {
              const error = voiceCallFailureText(state.turnError);
              return tr(error.key, error.params);
            })()}
          </Text>
        )}
        {state.fallback !== undefined && (
          <Text
            variant="footnote"
            tone="secondary"
            accessibilityLiveRegion="polite"
            style={styles.note}
          >
            {tr(voiceCallFallbackText(state.fallback).key)}
          </Text>
        )}
        {transcriptOpen && hasBubbles && (
          <View style={styles.bubbles}>
            {state.partial !== '' && (
              <View
                style={[
                  styles.bubble,
                  styles.userBubble,
                  { backgroundColor: `${t.warn}22`, borderColor: `${t.warn}55` },
                ]}
              >
                <Text variant="body" selectable>
                  {state.partial}
                </Text>
              </View>
            )}
            {state.replyText !== undefined && state.replyText !== '' && (
              <View
                style={[
                  styles.bubble,
                  styles.botBubble,
                  { backgroundColor: `${t.success}20`, borderColor: `${t.success}4d` },
                ]}
              >
                <Text variant="body" selectable>
                  {state.replyText}
                </Text>
              </View>
            )}
          </View>
        )}
        {otherChat && (
          <Pressable
            onPress={() => {
              router.push({ pathname: '/chat/[id]', params: { id: call.conversation } });
            }}
            accessibilityRole="button"
            accessibilityLabel={returnLabel}
            hitSlop={8}
            style={({ pressed }) => [styles.returnButton, pressed && { opacity: 0.6 }]}
          >
            <Phone size={15} color={t.accentBlue} />
            <Text variant="subhead" weight="semibold" style={{ color: t.accentBlue }}>
              {returnLabel}
            </Text>
          </Pressable>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  layer: {
    position: 'absolute',
    left: 0,
    right: 0,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 16,
    paddingVertical: 16,
    backgroundColor: 'rgba(0,0,0,0.45)',
  },
  card: {
    width: '100%',
    maxWidth: 420,
    maxHeight: '100%',
    gap: 12,
    padding: 16,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.card + 8,
    shadowOpacity: 0.25,
    shadowRadius: 18,
    shadowOffset: { width: 0, height: 8 },
    elevation: 8,
  },
  participants: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'center',
    gap: 28,
  },
  party: { alignItems: 'center', gap: 6 },
  teamContext: { textAlign: 'center' },
  userAvatar: {
    width: 56,
    height: 56,
    borderRadius: 28,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
  wave: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 3, height: 26 },
  status: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  timer: { fontVariant: ['tabular-nums'] },
  phase: { textAlign: 'center', flexShrink: 1 },
  step: {
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    maxWidth: '100%',
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: radius.pill,
  },
  note: { textAlign: 'center' },
  bubbles: { gap: 8 },
  bubble: {
    maxWidth: '100%',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.xl,
  },
  userBubble: { alignSelf: 'flex-end' },
  botBubble: { alignSelf: 'flex-start' },
  returnButton: {
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  flexText: { flexShrink: 1 },
});
