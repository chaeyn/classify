import { Stack } from 'expo-router';
import * as Linking from 'expo-linking';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useRef, useState } from 'react';
import { useColorScheme } from 'react-native';
import { useTheme } from '../components/theme';
import { boot, useClassify, type State } from '../lib/store';
import { loadLanguagePreference, useT } from '../i18n';
import { handlePairLink } from '../lib/pairIntake';
import { isPairLink } from '../lib/pairLink';
import { loadThemePreference } from '../lib/prefs';
import { LiveActivityHost } from '../components/LiveActivityHost';
import { loadVoiceLocalePreference } from '../lib/voiceLanguageRuntime';
import { useBadge, usePushTaps } from '../lib/push';
import { unreadTotal } from '../lib/unread';

const badge = (s: State): number | null => {
  if (!s.booted) return null;
  if (!s.pairing) return 0;
  if (s.connection?.kind !== 'connected') return null;
  return unreadTotal(s.conversations, s.hidden) + Object.values(s.approvals).filter((a) => a.state === 'pending').length;
};

export default function RootLayout() {
  const t = useTheme();
  const scheme = useColorScheme();

  const { t: tr } = useT();
  const booted = useClassify((s) => s.booted);
  const [links, setLinks] = useState<string[]>([]);
  const handled = useRef(0);
  usePushTaps(useClassify((s) => s.booted && s.pairing !== null));
  useBadge(useClassify(badge));

  useEffect(() => {
    void loadThemePreference();
    void loadLanguagePreference();
    void loadVoiceLocalePreference();
    void boot();
  }, []);

  useEffect(() => {
    let active = true;
    const receive = (url: string | null) => {
      if (active && url && isPairLink(url)) setLinks((queue) => [...queue, url]);
    };
    const subscription = Linking.addEventListener('url', ({ url }) => receive(url));
    void Linking.getInitialURL()
      .then(receive)
      .catch(() => {});
    return () => {
      active = false;
      subscription.remove();
    };
  }, []);

  useEffect(() => {
    if (!booted) return;
    while (handled.current < links.length) {
      const raw = links[handled.current];
      handled.current += 1;
      if (raw) handlePairLink(raw);
    }
  }, [booted, links]);

  return (
    <>
      <StatusBar style={scheme === 'light' ? 'dark' : 'light'} />
      <LiveActivityHost />
      <Stack
        screenOptions={{
          headerStyle: { backgroundColor: t.pane },
          headerShadowVisible: false,
          headerTintColor: t.text,
          headerTitleStyle: { fontWeight: '600', fontSize: 17 },
          headerBackButtonDisplayMode: 'minimal',
          contentStyle: { backgroundColor: t.pane },
        }}
      >
        <Stack.Screen name="index" options={{ headerShown: false }} />
        <Stack.Screen name="pair" options={{ title: tr('pair.title') }} />
        <Stack.Screen name="chat/[id]" options={{ headerShown: false }} />
        <Stack.Screen name="approvals" options={{ headerShown: false }} />
        <Stack.Screen name="workers" options={{ headerShown: false }} />
        <Stack.Screen name="settings/index" options={{ headerShown: false }} />
        <Stack.Screen name="settings/[section]" options={{ headerShown: false }} />
        <Stack.Screen name="bot/[id]" options={{ headerShown: false }} />
        <Stack.Screen name="bot/model" options={{ headerShown: false }} />
        <Stack.Screen name="bot/file" options={{ headerShown: false }} />
        <Stack.Screen name="bot/routine" options={{ headerShown: false }} />
        <Stack.Screen name="new/index" options={{ headerShown: false }} />
        <Stack.Screen name="new/team" options={{ headerShown: false }} />
        <Stack.Screen name="new/bot" options={{ headerShown: false }} />
      </Stack>
    </>
  );
}
