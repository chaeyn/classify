import { localeTag, useT } from '../i18n';
import { router } from 'expo-router';
import { CloudOff, RefreshCw, ShieldX, Truck } from 'lucide-react-native';
import { useState } from 'react';
import { Pressable, StyleSheet } from 'react-native';
import { changeAddress, reconnect, useClassify } from '../lib/store';
import { Text } from './Text';
import { radius, useTheme } from './theme';

const openConnection = () => router.push({ pathname: '/settings/[section]', params: { section: 'connection' } });

export function ConnectionBanner() {
  const t = useTheme();
  const { t: tr } = useT();
  const connection = useClassify((s) => s.connection);
  const [switching, setSwitching] = useState(false);
  if (!connection || connection.kind === 'connected') return null;
  const moved = connection.kind === 'refused' ? connection.moved : null;
  if (moved) {
    const address = moved.address;
    const onPress = () => {
      if (!address) return openConnection();
      setSwitching(true);
      void changeAddress(address).then((failure) => {
        setSwitching(false);
        if (failure !== null) openConnection();
      });
    };
    const date = new Date(moved.at).toLocaleDateString(localeTag(), { month: 'short', day: 'numeric' });
    return (
      <Pressable onPress={onPress} disabled={switching} style={[styles.banner, { backgroundColor: t.elevated }]}>
        <Truck size={15} color={t.textSecondary} />
        <Text variant="footnote" tone="secondary" style={{ flex: 1 }} numberOfLines={2}>
          {tr('banner.moved', { name: moved.name, date })}
        </Text>
        <Text variant="footnote" weight="semibold">
          {switching ? tr('banner.switching') : tr(address ? 'banner.switch' : 'banner.setAddress')}
        </Text>
      </Pressable>
    );
  }
  const refused = connection.kind === 'refused';
  const Icon = refused ? ShieldX : connection.kind === 'offline' ? CloudOff : RefreshCw;
  let text = tr('banner.connecting');
  if (connection.kind === 'offline') text = tr('banner.offline', { seconds: Math.round(connection.retryInMs / 1000) });
  if (refused) text = tr('banner.refused', { message: connection.message });
  return (
    <Pressable onPress={reconnect} style={[styles.banner, { backgroundColor: refused ? t.danger : t.elevated }]}>
      <Icon size={15} color={refused ? '#fff' : t.textSecondary} />
      <Text variant="footnote" tone="secondary" style={[{ flex: 1 }, refused && { color: '#fff' }]} numberOfLines={2}>
        {text}
      </Text>
      {!refused && (
        <Text variant="footnote" weight="semibold">
          {tr('banner.connectNow')}
        </Text>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  banner: { flexDirection: 'row', alignItems: 'center', gap: 8, marginHorizontal: 16, marginVertical: 6, paddingHorizontal: 14, paddingVertical: 10, borderRadius: radius.lg },
});
