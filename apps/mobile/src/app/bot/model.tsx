import { useLocalSearchParams } from 'expo-router';
import { Check, Search } from 'lucide-react-native';
import { useMemo, useState } from 'react';
import { Platform, Pressable, SectionList, StyleSheet, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { FloatingHeader, goBack, useHeaderSpace } from '../../components/FloatingHeader';
import { LoadState } from '../../components/SettingsUI';
import { Text } from '../../components/Text';
import { radius, useTheme } from '../../components/theme';
import { useT } from '../../i18n';
import { useServer } from '../../lib/server';
import { updateBot, useClassify } from '../../lib/store';
import type { ChainEntry } from '../../protocol';

export default function ModelPicker() {
  const t = useTheme();
  const { t: tr } = useT();
  const insets = useSafeAreaInsets();
  const top = useHeaderSpace();
  const { id } = useLocalSearchParams<{ id: string }>();
  const bot = useClassify((s) => s.bots[id]);
  const models = useServer('model.list', {});
  const accounts = useServer('account.list', {});
  const [query, setQuery] = useState('');
  const [error, setError] = useState<string | null>(null);

  const sections = useMemo(() => {
    const q = query.trim().toLowerCase();
    const label = (account: string) => accounts.data?.accounts.find((a) => a.id === account)?.label ?? account;
    return (models.data?.accounts ?? [])
      .map((list) => ({
        title: label(list.account),
        account: list.account,
        data: list.models.filter((m) => !q || [m.id, m.label, m.name].some((s) => s?.toLowerCase().includes(q))),
      }))
      .filter((s) => s.data.length > 0);
  }, [models.data, accounts.data, query]);

  const current = bot?.chain[0];
  const pick = async (entry: ChainEntry) => {
    if (!bot) return;
    setError(null);
    const rest = bot.chain.slice(1).filter((e) => !(e.account === entry.account && e.model === entry.model));
    try {
      await updateBot(bot.id, { chain: [entry, ...rest] });
      goBack();
    } catch (e) {
      setError(tr('settings.saveFailed', { message: e instanceof Error ? e.message : String(e) }));
    }
  };

  return (
    <View style={{ flex: 1, backgroundColor: t.pane }}>
      <SectionList
        sections={sections}
        keyExtractor={(m, i) => `${m.id}-${i}`}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        stickySectionHeadersEnabled={false}
        initialNumToRender={40}
        contentContainerStyle={{ paddingTop: top, paddingBottom: insets.bottom + 32, paddingHorizontal: 16 }}
        ListHeaderComponent={
          <View style={{ gap: 12, marginBottom: 8 }}>
            <View style={[styles.search, { backgroundColor: t.elevated }]}>
              <Search size={17} color={t.textTertiary} />
              <TextInput
                value={query}
                onChangeText={setQuery}
                placeholder={tr('bot.modelSearch')}
                placeholderTextColor={t.textTertiary}
                autoCapitalize="none"
                autoCorrect={false}
                style={[styles.input, { color: t.text }]}
              />
            </View>
            {error ? (
              <Text variant="footnote" tone="danger">
                {error}
              </Text>
            ) : null}
          </View>
        }
        renderSectionHeader={({ section }) => (
          <Text variant="footnote" weight="semibold" tone="tertiary" style={styles.header}>
            {section.title}
          </Text>
        )}
        renderItem={({ item, section, index }) => {
          const on = current?.account === section.account && current.model === item.id;
          const first = index === 0;
          const last = index === section.data.length - 1;
          return (
            <Pressable
              onPress={() => !on && void pick({ account: section.account, model: item.id })}
              style={({ pressed }) => [
                styles.row,
                { backgroundColor: pressed ? t.elevatedHover : t.elevated },
                first && styles.first,
                last && styles.last,
                !first && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: t.border },
              ]}
            >
              <View style={{ flex: 1, gap: 2 }}>
                <Text variant="callout" weight="medium" numberOfLines={1}>
                  {item.label ?? item.name ?? item.id}
                </Text>
                {item.label || item.name ? (
                  <Text variant="footnote" tone="tertiary" weight="mono" numberOfLines={1}>
                    {item.id}
                  </Text>
                ) : null}
              </View>
              {on ? <Check size={20} color={t.accentBlue} strokeWidth={2.4} /> : null}
            </Pressable>
          );
        }}
        ListEmptyComponent={
          <LoadState
            loading={models.loading && !models.data}
            error={models.error}
            empty={!!models.data && tr('bot.modelNone')}
            onRetry={models.reload}
            retryLabel={tr('common.retry')}
          />
        }
      />
      <FloatingHeader title={tr('bot.model')} />
    </View>
  );
}

const styles = StyleSheet.create({
  search: { flexDirection: 'row', alignItems: 'center', gap: 8, height: 44, borderRadius: radius.pill, paddingHorizontal: 14 },
  input: { flex: 1, fontSize: 16, paddingVertical: 0, ...(Platform.OS === 'web' ? { outlineStyle: 'none' as never } : null) },
  header: { paddingHorizontal: 6, paddingTop: 18, paddingBottom: 8 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 54, paddingHorizontal: 16, paddingVertical: 10 },
  first: { borderTopLeftRadius: radius.card + 4, borderTopRightRadius: radius.card + 4 },
  last: { borderBottomLeftRadius: radius.card + 4, borderBottomRightRadius: radius.card + 4 },
});
