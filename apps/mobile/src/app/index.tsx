import { Redirect, router } from 'expo-router';
import { Activity, ChevronDown, ChevronRight, Inbox, Info, MessageCircle, Pencil, Pin, PinOff, Search, SquarePen, Trash2, Waypoints, X } from 'lucide-react-native';
import { Fragment, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { BotAvatar } from '../avatar/BotAvatar';
import { ActionSheet, type Sheet } from '../components/ActionSheet';
import { ConnectionBanner } from '../components/ConnectionBanner';
import { Glass } from '../components/Glass';
import { IconButton } from '../components/IconButton';
import { SwipeRow, type SwipeAction } from '../components/SwipeRow';
import { TeamAvatar } from '../components/TeamAvatar';
import { Text } from '../components/Text';
import { radius, useTheme } from '../components/theme';
import { buildHomeSections, homeSectionOrder, mainConversations, splitBots } from '../lib/homeSections';
import { canDeleteConversation, deleteBot, deleteConversation, reconnect, togglePin, useClassify } from '../lib/store';
import { useT } from '../i18n';
import { initials } from '../lib/initials';
import { teamMemberIds } from '../lib/teams';
import { shortTime } from '../lib/time';
import { workerListSupported } from '../lib/workers';
import { usePersonName } from '../lib/usePersonName';
import type { Bot, Conversation } from '../protocol';

function openConversation(id: string) {
  router.push({ pathname: '/chat/[id]', params: { id } });
}

export default function Home() {
  const t = useTheme();
  const { t: tr } = useT();
  const insets = useSafeAreaInsets();
  const booted = useClassify((s) => s.booted);
  const pairing = useClassify((s) => s.pairing);
  const bots = useClassify((s) => s.bots);
  const conversations = useClassify((s) => s.conversations);
  const approvals = useClassify((s) => s.approvals);
  const pins = useClassify((s) => s.pins);
  const connection = useClassify((s) => s.connection?.kind);
  const loaded = useClassify((s) => s.features !== undefined);
  const workerSupported = useClassify((s) => workerListSupported(s.features));
  const readOnly = useClassify((s) => s.rosterCached);
  const [query, setQuery] = useState('');
  const [showSide, setShowSide] = useState(false);
  const [sheet, setSheet] = useState<Sheet | null>(null);

  const mainOf = useMemo(() => mainConversations(conversations), [conversations]);

  const { pinned, others } = useMemo(() => splitBots(bots, pins, mainOf), [bots, pins, mainOf]);

  const { searching, teams, items } = useMemo(
    () => buildHomeSections({ conversations, bots, query, showSide }),
    [conversations, bots, query, showSide],
  );
  const sections = homeSectionOrder({
    searching,
    pinned: pinned.length,
    teams: teams.length,
    bots: others.length,
    chats: items.length,
  });
  const personName = usePersonName();

  const pending = useMemo(() => Object.values(approvals).filter((a) => a.state === 'pending').length, [approvals]);

  if (!booted) return <ActivityIndicator style={{ marginTop: 80 }} />;
  if (!pairing) return <Redirect href="/pair" />;

  const barTop = insets.top + 6;
  const listTop = barTop + 44 + 4;

  const next = (sheetFor: () => Sheet) => setTimeout(() => setSheet(sheetFor()), 320);
  const fail = (title: string) => (e: unknown) => next(() => ({ title, message: e instanceof Error ? e.message : String(e), actions: [] }));

  const pinAction = (bot: Bot): SwipeAction => {
    const on = pins.includes(bot.id);
    return {
      label: on ? tr('home.unpin') : tr('home.pin'),
      icon: on ? PinOff : Pin,
      color: '#f5a524',
      onPress: () => void togglePin(bot.id).catch(fail(tr('home.pinFailed'))),
    };
  };

  const deleteBotSheet = (bot: Bot): Sheet => ({
    header: <BotAvatar botId={bot.id} appearance={bot.appearance} size={56} />,
    title: tr('home.deleteBotTitle', { name: bot.name }),
    message: tr('home.deleteBotBody'),
    actions: [{ label: tr('home.deleteBot'), icon: Trash2, destructive: true, onPress: () => void deleteBot(bot.id).catch(fail(tr('home.deleteBotFailed'))) }],
  });

  const deleteRoomSheet = (conv: Conversation): Sheet => {
    const name = conv.title ?? bots[conv.bot]?.name ?? '';
    return {
      title: conv.kind === 'team' ? tr('home.deleteTeamTitle', { name }) : tr('home.deleteQuickTitle', { name }),
      message: tr('home.deleteChatBody'),
      actions: [{ label: tr('home.deleteChat'), icon: Trash2, destructive: true, onPress: () => void deleteConversation(conv).catch(fail(tr('home.deleteChatFailed'))) }],
    };
  };

  const botMenu = (bot: Bot) => {
    const pin = pinAction(bot);
    const conv = mainOf[bot.id];
    setSheet({
      header: <BotAvatar botId={bot.id} appearance={bot.appearance} size={56} />,
      title: bot.name,
      actions: [
        ...(conv ? [{ label: tr('home.openChat'), icon: MessageCircle, onPress: () => openConversation(conv.id) }] : []),
        { label: tr('bot.title'), icon: Info, onPress: () => router.push({ pathname: '/bot/[id]', params: { id: bot.id } }) },
        { label: pins.includes(bot.id) ? tr('home.unpin') : tr('home.pinTop'), icon: pin.icon, onPress: pin.onPress },
        { label: tr('home.deleteBot'), icon: Trash2, destructive: true, onPress: () => next(() => deleteBotSheet(bot)) },
      ],
    });
  };

  const roomMenu = (conv: Conversation) => {
    const bot = bots[conv.bot];
    if (conv.kind === 'main') return botMenu(bot);
    if (!canDeleteConversation(conv)) return;
    if (conv.kind === 'team') {
      setSheet({
        title: conv.title ?? bot?.name,
        actions: [
          { label: tr('home.openChat'), icon: MessageCircle, onPress: () => openConversation(conv.id) },
          { label: tr('team.edit'), icon: Pencil, onPress: () => router.push({ pathname: '/team/[id]', params: { id: conv.id } }) },
          { label: tr('team.routeLog'), icon: Waypoints, onPress: () => router.push({ pathname: '/team/[id]/log', params: { id: conv.id } }) },
          { label: tr('home.deleteChat'), icon: Trash2, destructive: true, onPress: () => next(() => deleteRoomSheet(conv)) },
        ],
      });
      return;
    }
    setSheet({
      title: conv.title ?? bot.name,
      actions: [
        { label: tr('home.openChat'), icon: MessageCircle, onPress: () => openConversation(conv.id) },
        { label: tr('home.deleteChat'), icon: Trash2, destructive: true, onPress: () => next(() => deleteRoomSheet(conv)) },
      ],
    });
  };

  const header = (
    <>
      <ConnectionBanner />
      {sections.map((section) => {
        if (section === 'pinned') {
          return (
            <Fragment key={section}>
              <SectionTitle title={tr('home.pinnedBots')} />
              <Pinned bots={pinned} mainOf={mainOf} onMenu={readOnly ? undefined : botMenu} />
            </Fragment>
          );
        }
        if (section === 'teams') {
          return (
            <Fragment key={section}>
              <SectionTitle title={tr('home.teams')} />
              {teams.map((team) => (
                <SwipeRow
                  key={team.id}
                  right={readOnly ? undefined : { label: tr('home.delete'), icon: Trash2, color: t.danger, onPress: () => setSheet(deleteRoomSheet(team)) }}
                >
                  <TeamRow team={team} bots={bots} onLongPress={readOnly ? undefined : () => roomMenu(team)} />
                </SwipeRow>
              ))}
            </Fragment>
          );
        }
        if (section === 'bots') {
          return (
            <Fragment key={section}>
              <SectionTitle title={tr('home.bots')} />
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.strip}>
                {others.map((bot) => (
                  <Pressable
                    key={bot.id}
                    onPress={() => router.push({ pathname: '/bot/[id]', params: { id: bot.id } })}
                    onLongPress={readOnly ? undefined : () => botMenu(bot)}
                    style={({ pressed }) => [styles.chip, pressed && { opacity: 0.7 }]}
                  >
                    <BotAvatar botId={bot.id} appearance={bot.appearance} size={60} />
                    <Text variant="footnote" tone="secondary" numberOfLines={1} style={{ marginTop: 6 }}>
                      {bot.name}
                    </Text>
                  </Pressable>
                ))}
              </ScrollView>
            </Fragment>
          );
        }
        return <SectionTitle key={section} title={tr('home.chats')} />;
      })}
    </>
  );

  return (
    <View style={{ flex: 1, backgroundColor: t.pane }}>
      <FlatList
        data={items}
        keyExtractor={(item) => (item.type === 'row' ? item.conversation.id : 'more')}
        keyboardDismissMode="on-drag"
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ paddingTop: listTop, paddingBottom: insets.bottom + 96 }}
        scrollIndicatorInsets={{ top: listTop }}
        refreshControl={<RefreshControl refreshing={connection === 'connecting' && items.length > 0} onRefresh={reconnect} tintColor={t.textTertiary} progressViewOffset={listTop} />}
        ListHeaderComponent={header}
        ListEmptyComponent={
          connection === 'connected' && !loaded ? (
            <ActivityIndicator style={styles.empty} color={t.textTertiary} />
          ) : connection === 'connected' && (searching || teams.length === 0) ? (
            <Text variant="subhead" tone="tertiary" style={styles.empty}>
              {searching ? tr('home.noResults') : tr('home.empty')}
            </Text>
          ) : undefined
        }
        renderItem={({ item }) => {
          if (item.type === 'more') {
            return (
              <Pressable onPress={() => setShowSide((v) => !v)} style={({ pressed }) => [styles.more, pressed && { opacity: 0.6 }]}>
                <Text variant="callout" weight="medium" tone="secondary">
                  {tr('home.side')}
                </Text>
                {item.open ? <ChevronDown size={18} color={t.textSecondary} /> : <ChevronRight size={18} color={t.textSecondary} />}
                <Text variant="callout" tone="tertiary" style={{ marginLeft: 'auto' }}>
                  {item.count}
                </Text>
              </Pressable>
            );
          }
          const conv = item.conversation;
          const bot = bots[conv.bot];
          return (
            <SwipeRow
              left={!readOnly && conv.kind === 'main' ? pinAction(bot) : undefined}
              right={!readOnly && canDeleteConversation(conv) ? { label: tr('home.delete'), icon: Trash2, color: t.danger, onPress: () => setSheet(deleteRoomSheet(conv)) } : undefined}
            >
              <Row conversation={conv} bots={bots} pinned={conv.kind === 'main' && pins.includes(conv.bot)} onLongPress={readOnly ? undefined : () => roomMenu(conv)} />
            </SwipeRow>
          );
        }}
      />

      <View pointerEvents="none" style={[styles.statusShade, { height: insets.top, backgroundColor: t.pane }]} />
      <View pointerEvents="box-none" style={[styles.topBar, { top: barTop }]}>
        <Pressable onPress={() => router.push('/settings')} accessibilityLabel={tr('home.settings')} hitSlop={4} style={({ pressed }) => ({ opacity: pressed ? 0.75 : 1 })}>
          <Glass interactive style={styles.profile}>
            <Text variant="subhead" weight="semibold">
              {initials(personName)}
            </Text>
          </Glass>
        </Pressable>
        <View style={styles.topActions}>
          {workerSupported === true ? (
            <IconButton icon={Activity} label={tr('worker.title')} onPress={() => router.push('/workers')} />
          ) : null}
          <IconButton icon={Inbox} label={tr('home.approvals')} badge={pending} onPress={() => router.push('/approvals')} />
        </View>
      </View>

      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} pointerEvents="box-none" style={StyleSheet.absoluteFill}>
        <View pointerEvents="box-none" style={{ flex: 1, justifyContent: 'flex-end' }}>
          <View style={[styles.bottomBar, { paddingBottom: Math.max(insets.bottom, 12) }]}>
            <Glass interactive style={styles.search}>
              <Search size={18} color={t.textSecondary} />
              <TextInput
                value={query}
                onChangeText={setQuery}
                placeholder={tr('home.search')}
                placeholderTextColor={t.textSecondary}
                style={[styles.searchInput, { color: t.text }]}
                returnKeyType="search"
              />
              {query ? (
                <Pressable onPress={() => setQuery('')} hitSlop={8} accessibilityLabel={tr('home.clearSearch')}>
                  <X size={16} color={t.textSecondary} />
                </Pressable>
              ) : null}
            </Glass>
            <IconButton icon={SquarePen} label={tr('home.new')} size={48} onPress={() => router.push('/new')} />
          </View>
        </View>
      </KeyboardAvoidingView>

      <ActionSheet sheet={sheet} onClose={() => setSheet(null)} />
    </View>
  );
}

function SectionTitle({ title }: { title: string }) {
  return (
    <Text variant="footnote" weight="semibold" tone="tertiary" style={styles.section}>
      {title}
    </Text>
  );
}

function Pinned({ bots, mainOf, onMenu }: { bots: Bot[]; mainOf: Record<string, Conversation>; onMenu?: (bot: Bot) => void }) {
  const t = useTheme();
  const single = bots.length === 1;
  const size = single ? 104 : bots.length === 2 ? 84 : 68;
  return (
    <View style={styles.pinned}>
      {bots.map((bot) => {
        const conv = mainOf[bot.id];
        const unread = conv?.unread ?? 0;
        return (
          <Pressable
            key={bot.id}
            onPress={() => conv && openConversation(conv.id)}
            onLongPress={onMenu ? () => onMenu(bot) : undefined}
            style={({ pressed }) => [styles.pin, { width: single ? 200 : size + 32 }, pressed && { opacity: 0.7 }]}
          >
            <View>
              <BotAvatar botId={bot.id} appearance={bot.appearance} size={size} />
              {unread > 0 && (
                <View style={[styles.pinBadge, { backgroundColor: t.accentBlue, borderColor: t.pane }]}>
                  <Text variant="caption" weight="semibold" style={{ color: '#fff' }}>
                    {unread}
                  </Text>
                </View>
              )}
            </View>
            <Text variant={single ? 'title3' : 'subhead'} weight="semibold" numberOfLines={1} style={{ marginTop: single ? 12 : 8 }}>
              {bot.name}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

function TeamRow({ team, bots, onLongPress }: { team: Conversation; bots: Record<string, Bot>; onLongPress?: () => void }) {
  const t = useTheme();
  const { t: tr } = useT();
  const memberIds = teamMemberIds(team);
  const members = memberIds.map((id) => bots[id]).filter((b): b is Bot => !!b);
  const name = team.title ?? members[0]?.name ?? '';
  const count = memberIds.length;
  const countLabel = tr('home.teamMembers', { count });
  return (
    <Pressable
      onPress={() => openConversation(team.id)}
      onLongPress={onLongPress}
      accessibilityRole="button"
      accessibilityLabel={`${name}, ${countLabel}`}
      style={({ pressed }) => [styles.row, { backgroundColor: pressed ? t.elevated : t.pane }]}
    >
      <TeamAvatar bots={members} />
      <View style={styles.rowBody}>
        <View style={styles.rowLine}>
          <Text variant="headline" weight="semibold" numberOfLines={1} style={{ flexShrink: 1 }}>
            {name}
          </Text>
          <Text variant="subhead" tone="tertiary" style={{ marginLeft: 'auto' }}>
            {shortTime(team.lastAt)}
          </Text>
        </View>
        <View style={styles.rowLine}>
          <Text variant="subhead" tone="secondary" numberOfLines={1} style={{ flex: 1 }}>
            {team.preview || countLabel}
          </Text>
          {team.unread > 0 && (
            <View style={[styles.unreadBadge, { backgroundColor: t.accentBlue }]}>
              <Text variant="caption" weight="semibold" style={{ color: '#fff' }}>
                {team.unread}
              </Text>
            </View>
          )}
        </View>
      </View>
    </Pressable>
  );
}

function Row({ conversation, bots, pinned, onLongPress }: { conversation: Conversation; bots: Record<string, Bot>; pinned: boolean; onLongPress?: () => void }) {
  const t = useTheme();
  const bot = bots[conversation.bot];
  const members = (conversation.members ?? []).map((m) => bots[m.bot]).filter(Boolean);
  const isTeam = conversation.kind === 'team' && members.length > 0;
  const subtitle = conversation.preview || (isTeam ? members.map((m) => m.name).join(', ') : '');
  const unread = conversation.unread > 0;
  const { t: tr } = useT();
  const kindLabel = conversation.kind === 'quick' ? tr('home.kind.quick') : conversation.kind === 'briefing' ? tr('home.kind.briefing') : null;
  return (
    <Pressable
      onPress={() => openConversation(conversation.id)}
      onLongPress={onLongPress}
      style={({ pressed }) => [styles.row, { backgroundColor: pressed ? t.elevated : t.pane }]}
    >
      {isTeam ? <AvatarStack bots={members} /> : <BotAvatar botId={bot.id} appearance={bot.appearance} size={AVATAR} />}
      <View style={styles.rowBody}>
        <View style={styles.rowLine}>
          <Text variant="headline" weight="semibold" numberOfLines={1} style={{ flexShrink: 1 }}>
            {conversation.title ?? bot.name}
          </Text>
          {kindLabel && (
            <Text variant="caption" tone="tertiary">
              {kindLabel}
            </Text>
          )}
          {pinned && <Pin size={12} color={t.textTertiary} />}
          <Text variant="subhead" tone={unread ? 'primary' : 'tertiary'} style={{ marginLeft: 'auto' }}>
            {shortTime(conversation.lastAt)}
          </Text>
        </View>
        {subtitle || unread ? (
          <View style={styles.rowLine}>
            <Text variant="subhead" tone="secondary" numberOfLines={1} style={{ flex: 1 }}>
              {subtitle}
            </Text>
            {unread && <View style={[styles.dot, { backgroundColor: t.accentBlue }]} />}
          </View>
        ) : null}
      </View>
    </Pressable>
  );
}

const AVATAR = 52;

function AvatarStack({ bots }: { bots: Bot[] }) {
  const [a, b, c] = bots;
  return (
    <View style={{ width: AVATAR, height: AVATAR }}>
      {a && <View style={{ position: 'absolute', left: 0, top: 0 }}><BotAvatar botId={a.id} appearance={a.appearance} size={30} /></View>}
      {b && <View style={{ position: 'absolute', right: 0, top: 5 }}><BotAvatar botId={b.id} appearance={b.appearance} size={28} /></View>}
      {c && <View style={{ position: 'absolute', left: 10, bottom: 0 }}><BotAvatar botId={c.id} appearance={c.appearance} size={28} /></View>}
    </View>
  );
}

const styles = StyleSheet.create({
  statusShade: { position: 'absolute', left: 0, right: 0, top: 0 },
  topBar: { position: 'absolute', left: 16, right: 16, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  topActions: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  profile: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  pinned: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', paddingHorizontal: 16, paddingTop: 8, paddingBottom: 8, rowGap: 16 },
  pin: { alignItems: 'center' },
  pinBadge: { position: 'absolute', top: -2, right: -2, minWidth: 22, height: 22, borderRadius: 11, borderWidth: 2, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 5 },
  section: { paddingHorizontal: 20, paddingTop: 18, paddingBottom: 8 },
  strip: { paddingHorizontal: 14, gap: 4 },
  chip: { width: 76, alignItems: 'center' },
  row: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 20, paddingVertical: 10, gap: 14 },
  rowBody: { flex: 1, gap: 3 },
  rowLine: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  dot: { width: 9, height: 9, borderRadius: 5 },
  unreadBadge: { minWidth: 22, height: 22, borderRadius: 11, paddingHorizontal: 6, alignItems: 'center', justifyContent: 'center' },
  more: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 20, paddingVertical: 16 },
  bottomBar: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 16, paddingTop: 8 },
  search: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8, height: 48, borderRadius: radius.pill, paddingHorizontal: 18 },
  searchInput: { flex: 1, fontSize: 17, paddingVertical: 0, ...(Platform.OS === 'web' ? { outlineStyle: 'none' as never } : null) },
  empty: { textAlign: 'center', marginTop: 60 },
});
