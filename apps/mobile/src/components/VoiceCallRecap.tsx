import { Phone } from 'lucide-react-native';
import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { localeTag, useT } from '../i18n';
import { ChatSheet } from './ChatSheet';
import { Text } from './Text';
import { radius, useTheme } from './theme';
import {
  voiceCallRecapAssistantName,
  voiceCallRecapTitle,
  voiceCallTeamContextText,
  type VoiceCallRecap,
  type VoiceCallRecapTeam,
} from '../lib/voiceCall';

function transcriptTime(at: number): string {
  return new Date(at).toLocaleTimeString(localeTag(), { hour: 'numeric', minute: '2-digit' });
}

export function VoiceCallRecapCard({
  recap,
  team,
}: {
  recap: VoiceCallRecap;
  team?: VoiceCallRecapTeam;
}) {
  const t = useTheme();
  const { t: tr } = useT();
  const [open, setOpen] = useState(false);
  const title = voiceCallRecapTitle(recap);
  const assistantName = voiceCallRecapAssistantName(team);
  const teamContext = voiceCallTeamContextText(
    assistantName || tr('voice.call.yourBot'),
    team?.team,
  );
  return (
    <View
      style={[
        styles.card,
        { backgroundColor: t.card, borderColor: t.border },
      ]}
      accessibilityLabel={tr('voice.call.recap.label')}
    >
      <View style={styles.head}>
        <View style={[styles.icon, { backgroundColor: `${t.success}22` }]}>
          <Phone size={16} color={t.success} />
        </View>
        <Text variant="body" style={styles.title}>
          {tr(title.key, title.params)}
        </Text>
      </View>
      {teamContext && (
        <Text variant="footnote" tone="secondary">
          {tr(teamContext.key, teamContext.params)}
        </Text>
      )}
      <Pressable
        onPress={() => setOpen(true)}
        accessibilityRole="button"
        accessibilityLabel={tr('voice.call.recap.viewTranscript')}
        hitSlop={8}
        style={({ pressed }) => [styles.button, pressed && { opacity: 0.6 }]}
      >
        <Text variant="subhead" weight="semibold" style={{ color: t.accentBlue }}>
          {tr('voice.call.recap.viewTranscript')}
        </Text>
      </Pressable>
      <ChatSheet
        visible={open}
        title={tr('voice.call.transcript.title')}
        onClose={() => setOpen(false)}
      >
        <ScrollView
          style={{ maxHeight: 420 }}
          contentContainerStyle={styles.sheetBody}
        >
          {recap.transcript.length === 0 ? (
            <Text variant="subhead" tone="secondary">
              {tr('voice.call.transcript.empty')}
            </Text>
          ) : (
            recap.transcript.map((turn, index) => (
              <View key={index} style={styles.turn}>
                <View style={styles.meta}>
                  <Text variant="footnote" weight="semibold" tone="secondary">
                    {turn.role === 'user'
                      ? tr('voice.call.transcript.user')
                      : assistantName || tr('voice.call.transcript.assistant')}
                  </Text>
                  {turn.at !== undefined && (
                    <Text variant="caption" tone="tertiary">
                      {transcriptTime(turn.at)}
                    </Text>
                  )}
                </View>
                <Text variant="body" selectable>
                  {turn.text}
                </Text>
              </View>
            ))
          )}
        </ScrollView>
      </ChatSheet>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    gap: 8,
    marginVertical: 4,
    padding: 14,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.card,
    alignSelf: 'flex-start',
    width: '100%',
  },
  head: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  icon: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: { flex: 1, minWidth: 0 },
  button: { alignSelf: 'flex-start', paddingVertical: 4 },
  sheetBody: { gap: 14, paddingHorizontal: 16, paddingVertical: 14 },
  turn: { gap: 4 },
  meta: { flexDirection: 'row', alignItems: 'center', gap: 8 },
});
