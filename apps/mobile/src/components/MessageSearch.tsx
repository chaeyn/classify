import { Search, X } from 'lucide-react-native';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Modal,
  Pressable,
  StyleSheet,
  TextInput,
  View,
  type TextInputInstance,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useT, type T } from '../i18n';
import {
  errorCode,
  errorMessage,
  includeTeamReplies,
  MESSAGE_SEARCH_LIMIT,
  SEARCH_DEBOUNCE_MS,
  searchQuery,
  snippetParts,
  type MessageSearchHit,
} from '../lib/chatExtras';
import type { ServerFeature } from '../lib/serverFeature';
import { searchMessages } from '../lib/store';
import { stamp } from '../lib/time';
import { featureMissingText, type Bot, type Conversation, type Message } from '../protocol';
import { Glass } from './Glass';
import { Text } from './Text';
import { radius, useTheme } from './theme';

function searchError(error: unknown, tr: T): string {
  const code = errorCode(error);
  if (code === 'unknown_method' || code === 'outdated') {
    return featureMissingText({ side: 'server', feature: 'message.search' });
  }
  if (code === 'offline') return tr('client.notConnected');
  return errorMessage(error);
}

export function MessageSearch({
  visible,
  conversation,
  title,
  messages,
  bots,
  feature,
  connected,
  onClose,
  onOpen,
}: {
  visible: boolean;
  conversation: Conversation | null;
  title: string;
  messages: readonly Message[];
  bots: Readonly<Record<string, Bot>>;
  feature: ServerFeature;
  connected: boolean;
  onClose: () => void;
  onOpen: (hit: MessageSearchHit, query: string) => void;
}) {
  const t = useTheme();
  const { t: tr } = useT();
  const insets = useSafeAreaInsets();
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<{ key: string; hits: MessageSearchHit[] } | null>(null);
  const [failure, setFailure] = useState<{ key: string; text: string } | null>(null);
  const inputRef = useRef<TextInputInstance>(null);

  const changeQuery = (next: string) => {
    setQuery(next);
    setFound(null);
    setFailure(null);
  };
  const reset = () => changeQuery('');
  const open = () => {
    reset();
    setTimeout(() => inputRef.current?.focus(), 60);
  };
  const close = () => {
    reset();
    onClose();
  };

  const raw = searchQuery(query);
  const bot = conversation?.bot ?? null;
  const scope = conversation?.id;
  const key = raw !== null && scope ? `${scope}\u0000${raw}` : null;
  const missing = feature === 'missing';

  useEffect(() => {
    if (!visible || key === null || raw === null || bot === null || !connected || missing) return;
    let stale = false;
    const timer = setTimeout(() => {
      void searchMessages(raw, { bot, conversation: scope, limit: MESSAGE_SEARCH_LIMIT })
        .then((hits) => {
          if (stale) return;
          setFound({ key, hits });
          setFailure(null);
        })
        .catch((error: unknown) => {
          if (stale) return;
          setFound({ key, hits: [] });
          setFailure({ key, text: tr('chat.search.failed', { error: searchError(error, tr) }) });
        });
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [visible, key, raw, bot, scope, connected, missing, tr]);

  const scoped = useMemo(
    () => (visible && conversation && raw && found?.key === key ? includeTeamReplies(found.hits, conversation, messages, raw) : []),
    [visible, conversation, found, key, messages, raw],
  );
  const error = key !== null && failure?.key === key ? failure.text : null;
  const settled = key !== null && found?.key === key;

  let body: ReactNode;
  if (missing) {
    body = <Notice text={featureMissingText({ side: 'server', feature: 'message.search' })} />;
  } else if (!connected) {
    body = <Notice text={tr('chat.search.offline')} />;
  } else if (raw === null) {
    body = <Notice text={tr('chat.search.hint')} />;
  } else if (error) {
    body = <Notice text={error} danger />;
  } else if (!settled) {
    body = (
      <View style={styles.center}>
        <ActivityIndicator color={t.textTertiary} />
      </View>
    );
  } else if (scoped.length === 0) {
    body = <Notice text={tr('chat.search.noResults')} />;
  } else {
    body = (
      <FlatList
        data={scoped}
        keyExtractor={(hit) => hit.message}
        automaticallyAdjustKeyboardInsets
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        contentContainerStyle={{ paddingHorizontal: 12, paddingBottom: insets.bottom + 24 }}
        renderItem={({ item }) => {
          const loaded = messages.find((message) => message.id === item.message);
          const speaker = loaded?.kind === 'user' ? tr('person.you') : bots[item.bot]?.name ?? title;
          return (
            <Pressable
              onPress={() => onOpen(item, raw ?? '')}
              accessibilityRole="button"
              style={({ pressed }) => [
                styles.row,
                { borderBottomColor: t.border },
                pressed && { backgroundColor: t.hover },
              ]}
            >
              <View style={styles.rowHead}>
                <Text variant="footnote" tone="secondary" numberOfLines={1} style={{ flexShrink: 1 }}>
                  {speaker}
                </Text>
                <Text variant="footnote" tone="tertiary">
                  {stamp(item.createdAt)}
                </Text>
              </View>
              <Text variant="subhead" tone="secondary" numberOfLines={4}>
                {snippetParts(item.snippet).map((part, index) =>
                  part.marked ? (
                    <Text key={index} variant="subhead" weight="semibold" tone="primary">
                      {part.text}
                    </Text>
                  ) : (
                    part.text
                  ),
                )}
              </Text>
            </Pressable>
          );
        }}
      />
    );
  }

  return (
    <Modal
      visible={visible}
      animationType="slide"
      presentationStyle="fullScreen"
      onShow={open}
      onRequestClose={close}
    >
      <View style={[styles.pane, { backgroundColor: t.pane, paddingTop: insets.top + 8 }]}>
        <View style={styles.header}>
          <Glass style={styles.searchBox}>
            <Search size={18} color={t.textSecondary} />
            <TextInput
              ref={inputRef}
              value={query}
              onChangeText={changeQuery}
              placeholder={tr('chat.search.placeholder')}
              placeholderTextColor={t.textSecondary}
              autoFocus
              autoCorrect={false}
              autoCapitalize="none"
              maxLength={1000}
              returnKeyType="search"
              style={[styles.input, { color: t.text }]}
            />
            {query ? (
              <Pressable onPress={reset} hitSlop={8} accessibilityLabel={tr('chat.search.clear')}>
                <X size={16} color={t.textSecondary} />
              </Pressable>
            ) : null}
          </Glass>
          <Pressable onPress={close} hitSlop={8} accessibilityRole="button" accessibilityLabel={tr('common.cancel')} style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}>
            <Text variant="callout" weight="medium">
              {tr('common.cancel')}
            </Text>
          </Pressable>
        </View>
        {body}
      </View>
    </Modal>
  );
}

function Notice({ text, danger }: { text: string; danger?: boolean }) {
  return (
    <Text variant="subhead" tone={danger ? 'danger' : 'tertiary'} style={styles.notice}>
      {text}
    </Text>
  );
}

const styles = StyleSheet.create({
  pane: { flex: 1 },
  header: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 14, paddingBottom: 10 },
  searchBox: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8, height: 44, borderRadius: radius.pill, paddingHorizontal: 14 },
  input: { flex: 1, fontSize: 17, paddingVertical: 0 },
  center: { alignItems: 'center', paddingTop: 48 },
  notice: { textAlign: 'center', paddingHorizontal: 28, paddingTop: 40 },
  row: { gap: 4, paddingVertical: 12, paddingHorizontal: 4, borderBottomWidth: StyleSheet.hairlineWidth },
  rowHead: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', gap: 8 },
});
