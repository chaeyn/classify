import Constants from 'expo-constants';
import { router } from 'expo-router';
import { Bell, Brain, Gauge, Globe, Laptop, Mic, Plug, Search, Settings as Cog, Waypoints, Zap, type LucideIcon } from 'lucide-react-native';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { FloatingHeader, useHeaderSpace } from '../../components/FloatingHeader';
import { Glass } from '../../components/Glass';
import { Card, Row, StatusDot } from '../../components/SettingsUI';
import { Text } from '../../components/Text';
import { radius, useTheme } from '../../components/theme';
import { useT, type MessageKey } from '../../i18n';
import { initials } from '../../lib/initials';
import { PUSH_SETTINGS } from '../../lib/push';
import { useClassify } from '../../lib/store';
import { usePersonName } from '../../lib/usePersonName';

export type Section = 'general' | 'notifications' | 'models' | 'usage' | 'memory' | 'websearch' | 'teamrouting' | 'voice' | 'connection' | 'devices' | 'connectors';

const NAVIGATION: { label: MessageKey; items: { id: Section; icon: LucideIcon; tint: string }[] }[] = [
  {
    label: 'settings.group.app',
    items: [
      { id: 'general', icon: Cog, tint: '#8e8e93' },
      ...(PUSH_SETTINGS ? [{ id: 'notifications' as const, icon: Bell, tint: '#ff3b30' }] : []),
    ],
  },
  {
    label: 'settings.group.bots',
    items: [
      { id: 'models', icon: Zap, tint: '#f5a524' },
      { id: 'usage', icon: Gauge, tint: '#30c95c' },
      { id: 'memory', icon: Brain, tint: '#c86df0' },
      { id: 'websearch', icon: Search, tint: '#1884fc' },
      { id: 'teamrouting', icon: Waypoints, tint: '#ff8a3d' },
      { id: 'voice', icon: Mic, tint: '#ff5a8a' },
    ],
  },
  {
    label: 'settings.group.connections',
    items: [
      { id: 'connection', icon: Globe, tint: '#1884fc' },
      { id: 'devices', icon: Laptop, tint: '#5e5ce6' },
      { id: 'connectors', icon: Plug, tint: '#00b3a4' },
    ],
  },
];

export default function Settings() {
  const t = useTheme();
  const { t: tr } = useT();
  const insets = useSafeAreaInsets();
  const top = useHeaderSpace();
  const kind = useClassify((s) => s.connection?.kind);
  const dot = kind === 'connected' ? t.success : kind === 'refused' ? t.danger : t.warn;
  const version = Constants.expoConfig?.version ?? '';
  const personName = usePersonName();

  return (
    <View style={{ flex: 1, backgroundColor: t.pane }}>
      <ScrollView contentContainerStyle={{ paddingTop: top, paddingBottom: insets.bottom + 32, paddingHorizontal: 16, gap: 24 }}>
        <View style={styles.hero}>
          <Glass style={styles.avatar}>
            <Text style={{ fontSize: 30, lineHeight: 36 }} weight="semibold">
              {initials(personName)}
            </Text>
          </Glass>
          <Text variant="title2" weight="bold" numberOfLines={1}>
            {personName}
          </Text>
          <View style={[styles.status, { backgroundColor: t.elevated }]}>
            <StatusDot color={dot} />
            <Text variant="footnote" weight="medium" tone="secondary">
              {kind ? tr(`state.${kind}`) : '-'}
            </Text>
          </View>
        </View>

        {NAVIGATION.map((group) => (
          <Card key={group.label} title={tr(group.label)}>
            {group.items.map((item) => (
              <Row
                key={item.id}
                icon={item.icon}
                tint={item.tint}
                label={tr(`settings.section.${item.id}`)}
                onPress={() => router.push({ pathname: '/settings/[section]', params: { section: item.id } })}
              />
            ))}
          </Card>
        ))}

        <Text variant="footnote" tone="tertiary" style={{ textAlign: 'center', paddingHorizontal: 12 }}>
          {tr('settings.desktopOnly')}
          {version ? `\n\n${tr('settings.version', { version })}` : ''}
        </Text>
      </ScrollView>
      <FloatingHeader title={tr('settings.title')} />
    </View>
  );
}

const styles = StyleSheet.create({
  hero: { alignItems: 'center', gap: 10, paddingBottom: 4 },
  avatar: { width: 88, height: 88, borderRadius: 44, alignItems: 'center', justifyContent: 'center' },
  status: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12, paddingVertical: 6, borderRadius: radius.pill },
});
