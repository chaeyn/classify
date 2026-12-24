import { Stack, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  RefreshControl,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { FloatingHeader, useHeaderSpace } from '../../../components/FloatingHeader';
import { TeamRouteLogRow } from '../../../components/TeamRouteLogRow';
import { Text } from '../../../components/Text';
import { useTheme } from '../../../components/theme';
import { useT } from '../../../i18n';
import { useServerFeature } from '../../../lib/server';
import { loadTeamRouteLog, useClassify } from '../../../lib/store';
import { routeLogForTeam } from '../../../lib/teamOps';
import { featureMissingText } from '../../../protocol';

export default function TeamRouteLog() {
  const t = useTheme();
  const { t: tr } = useT();
  const insets = useSafeAreaInsets();
  const top = useHeaderSpace();
  const { id } = useLocalSearchParams<{ id: string }>();
  const bots = useClassify((s) => s.bots);
  const routeLog = useClassify((s) => s.routeLog);
  const feature = useServerFeature('team.routeLog');
  const requested = useRef(false);
  const load = useCallback(() => {
    void loadTeamRouteLog().catch(() => undefined);
  }, []);

  useEffect(() => {
    if (feature !== 'ready' || requested.current) return;
    requested.current = true;
    load();
  }, [feature, load]);

  const rows = useMemo(
    () => routeLogForTeam(routeLog.rows, id),
    [routeLog.rows, id],
  );

  const waiting = !routeLog.loaded && (routeLog.loading || feature === 'checking');
  const missing =
    feature === 'missing'
      ? featureMissingText({ side: 'server', feature: 'team.routeLog' })
      : null;

  return (
    <View style={{ flex: 1, backgroundColor: t.pane }}>
      <Stack.Screen options={{ headerShown: false }} />
      {missing ? (
        <Text
          variant="subhead"
          tone="tertiary"
          style={{ paddingTop: top + 16, paddingHorizontal: 24, textAlign: 'center' }}
        >
          {missing}
        </Text>
      ) : waiting ? (
        <ActivityIndicator style={{ marginTop: top + 32 }} color={t.textTertiary} />
      ) : routeLog.error && rows.length === 0 ? (
        <View style={{ paddingTop: top + 24, paddingHorizontal: 24, alignItems: 'center', gap: 12 }}>
          <Text variant="subhead" tone="danger" style={{ textAlign: 'center' }}>
            {tr('teamLog.loadFailed', { message: routeLog.error })}
          </Text>
          <Pressable onPress={load} hitSlop={8}>
            <Text variant="subhead" weight="semibold" style={{ color: t.accentBlue }}>
              {tr('common.retry')}
            </Text>
          </Pressable>
        </View>
      ) : (
        <FlatList
          data={rows}
          keyExtractor={(row) => row.id}
          contentContainerStyle={{
            paddingTop: top,
            paddingHorizontal: 16,
            paddingBottom: insets.bottom + 24,
            gap: 12,
          }}
          ListEmptyComponent={
            <Text
              variant="subhead"
              tone="tertiary"
              style={{ textAlign: 'center', marginTop: 40 }}
            >
              {tr('teamLog.empty')}
            </Text>
          }
          renderItem={({ item }) => <TeamRouteLogRow row={item} bots={bots} />}
          refreshControl={
            <RefreshControl
              refreshing={routeLog.loading}
              onRefresh={load}
              tintColor={t.textTertiary}
              progressViewOffset={top}
            />
          }
        />
      )}
      <FloatingHeader title={tr('team.routeLog')} />
    </View>
  );
}
