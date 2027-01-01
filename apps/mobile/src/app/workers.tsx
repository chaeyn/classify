import { useFocusEffect } from 'expo-router';
import { useCallback, useMemo, useState } from 'react';
import { FlatList, RefreshControl, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ConnectionBanner } from '../components/ConnectionBanner';
import { FloatingHeader, useHeaderSpace } from '../components/FloatingHeader';
import { Text } from '../components/Text';
import { WorkerRowView, WorkerSectionHeader, useWorkerNow } from '../components/WorkerList';
import { useTheme } from '../components/theme';
import { useT } from '../i18n';
import { loadAllWorkers, useClassify } from '../lib/store';
import { isLiveWorker, workerListItems, workerListSupported } from '../lib/workers';

export default function Workers() {
  const t = useTheme();
  const { t: tr } = useT();
  const insets = useSafeAreaInsets();
  const top = useHeaderSpace();
  const workers = useClassify((s) => s.workers);
  const bots = useClassify((s) => s.bots);
  const supported = useClassify((s) => workerListSupported(s.features));
  const notice = useClassify((s) => s.workerNotice);
  const connected = useClassify((s) => s.connection?.kind === 'connected');
  const [refreshing, setRefreshing] = useState(false);
  const all = useMemo(() => Object.values(workers), [workers]);
  const anyLive = useMemo(() => all.some(isLiveWorker), [all]);
  const now = useWorkerNow(anyLive);
  const outdated = supported === false || notice === 'outdated';
  const refresh = useCallback(async () => {
    if (outdated || !connected) return;
    setRefreshing(true);
    try {
      await loadAllWorkers();
    } finally {
      setRefreshing(false);
    }
  }, [connected, outdated]);
  useFocusEffect(
    useCallback(() => {
      void refresh();
    }, [refresh]),
  );
  const items = useMemo(
    () => (outdated ? [] : workerListItems(all, now)),
    [all, now, outdated],
  );
  const loading = connected && supported === null && !outdated;
  return (
    <View style={{ flex: 1, backgroundColor: t.pane }}>
      <FlatList
        data={items}
        keyExtractor={(item) =>
          item.kind === 'section' ? `section:${item.section}` : `worker:${item.worker.id}`
        }
        contentContainerStyle={{
          paddingTop: top,
          paddingBottom: insets.bottom + 24,
          paddingHorizontal: 16,
        }}
        ListHeaderComponent={<ConnectionBanner />}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => void refresh()}
            tintColor={t.textTertiary}
            progressViewOffset={top}
          />
        }
        ListEmptyComponent={
          <Text
            variant="subhead"
            tone={outdated ? 'secondary' : 'tertiary'}
            style={styles.empty}
          >
            {outdated
              ? tr('worker.outdated')
              : loading
                ? tr('common.loading')
                : tr('worker.empty')}
          </Text>
        }
        renderItem={({ item }) =>
          item.kind === 'section' ? (
            <WorkerSectionHeader section={item.section} />
          ) : (
            <WorkerRowView worker={item.worker} bots={bots} now={now} />
          )
        }
      />
      <FloatingHeader title={tr('worker.title')} />
    </View>
  );
}

const styles = StyleSheet.create({
  empty: { textAlign: 'center', marginTop: 40 },
});
