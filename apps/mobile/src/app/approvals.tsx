import { useMemo } from 'react';
import { FlatList, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ApprovalCard } from '../components/ApprovalCard';
import { ConnectionBanner } from '../components/ConnectionBanner';
import { FloatingHeader, useHeaderSpace } from '../components/FloatingHeader';
import { Text } from '../components/Text';
import { useTheme } from '../components/theme';
import { useT } from '../i18n';
import { useClassify } from '../lib/store';

export default function Approvals() {
  const t = useTheme();
  const { t: tr } = useT();
  const insets = useSafeAreaInsets();
  const top = useHeaderSpace();
  const approvals = useClassify((s) => s.approvals);
  const bots = useClassify((s) => s.bots);
  const rows = useMemo(
    () => Object.values(approvals).filter((a) => a.state === 'pending').sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    [approvals],
  );
  return (
    <View style={{ flex: 1, backgroundColor: t.pane }}>
      <FlatList
        data={rows}
        keyExtractor={(a) => a.id}
        contentContainerStyle={{ paddingTop: top, paddingHorizontal: 16, paddingBottom: insets.bottom + 24, gap: 16 }}
        ListHeaderComponent={<ConnectionBanner />}
        ListEmptyComponent={
          <Text variant="subhead" tone="tertiary" style={{ textAlign: 'center', marginTop: 40 }}>
            {tr('approval.empty')}
          </Text>
        }
        renderItem={({ item }) => <ApprovalCard approval={item} botName={bots[item.bot]?.name} />}
      />
      <FloatingHeader title={tr('approval.title')} />
    </View>
  );
}
