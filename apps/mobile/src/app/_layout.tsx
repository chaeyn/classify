import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useEffect } from 'react';
import { useColorScheme } from 'react-native';
import { useTheme } from '../components/theme';
import { boot, useMaru, type State } from '../lib/store';
import { loadLanguagePreference, useT } from '../i18n';
import { loadThemePreference } from '../lib/prefs';
import { useBadge, usePushTaps } from '../lib/push';

const badge = (s: State): number | null => {
  if (!s.booted) return null;
  if (!s.pairing) return 0;
  if (s.connection?.kind !== 'connected') return null;
  const hidden = new Set(s.hidden);
  const unread = Object.values(s.conversations).reduce(
    (n, c) => (c.kind === 'main' && hidden.has(c.bot) ? n : n + c.unread),
    0,
  );
  return unread + Object.values(s.approvals).filter((a) => a.state === 'pending').length;
};

export default function RootLayout() {
  const t = useTheme();
  const scheme = useColorScheme();

  const { t: tr } = useT();
  usePushTaps(useMaru((s) => s.booted && s.pairing !== null));
  useBadge(useMaru(badge));

  useEffect(() => {
    void loadThemePreference();
    void loadLanguagePreference();
    void boot();
  }, []);

  return (
    <>
      <StatusBar style={scheme === 'light' ? 'dark' : 'light'} />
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
        <Stack.Screen name="settings/index" options={{ headerShown: false }} />
        <Stack.Screen name="settings/[section]" options={{ headerShown: false }} />
        <Stack.Screen name="bot/[id]" options={{ headerShown: false }} />
        <Stack.Screen name="bot/model" options={{ headerShown: false }} />
        <Stack.Screen name="bot/file" options={{ headerShown: false }} />
        <Stack.Screen name="new/index" options={{ headerShown: false }} />
        <Stack.Screen name="new/team" options={{ headerShown: false }} />
        <Stack.Screen name="new/bot" options={{ headerShown: false }} />
      </Stack>
    </>
  );
}
