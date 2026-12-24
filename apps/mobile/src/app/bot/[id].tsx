import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { Check, FileText, MessageCircle, Play, Plus, Trash2 } from 'lucide-react-native';
import { useCallback, useMemo, useState } from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, Switch, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AVATAR_COLORS, AVATAR_IDS, resolveAvatar } from '../../avatar/appearance';
import { BotAvatar } from '../../avatar/BotAvatar';
import { ActionSheet, type Sheet } from '../../components/ActionSheet';
import { FloatingHeader, useHeaderSpace } from '../../components/FloatingHeader';
import { SelectableText } from '../../components/SelectableText';
import { Card, LoadState, Options, Row, SwitchRow } from '../../components/SettingsUI';
import { Text } from '../../components/Text';
import { radius, useTheme } from '../../components/theme';
import { localeTag, useT, type T } from '../../i18n';
import { deleteRoutine } from '../../lib/routineActions';
import { formatClockTime } from '../../lib/routineDraft';
import { call, key, useServer } from '../../lib/server';
import { deleteBot, togglePin, updateBot, useClassify, type BotPatch } from '../../lib/store';
import { shortTime } from '../../lib/time';
import { HANDOFF_SECONDS_DEFAULT, SOUL_SECTIONS, type HandoffMode, type PermissionMode, type Routine, type Schedule } from '../../protocol';

const PERMISSIONS: PermissionMode[] = ['read-only', 'guarded', 'workspace', 'full'];
const HANDOFFS: HandoffMode[] = ['ask', 'auto', 'off'];
const DEFAULT = '__default';

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function scheduleText(schedule: Schedule, tr: T): string {
  if (schedule.kind === 'every') {
    return schedule.minutes % 60 === 0 ? tr('bot.everyHours', { count: schedule.minutes / 60 }) : tr('bot.every', { count: schedule.minutes });
  }
  if (schedule.kind === 'once') return tr('bot.once', { time: shortTime(schedule.at) });
  const times = schedule.times.map((time) => formatClockTime(time)).join(', ');
  const days = [...schedule.days].sort();
  if (days.length === 7) return tr('bot.daily', { times });
  if (days.join() === '1,2,3,4,5') return tr('bot.weekdays', { times });
  const names = days.map((d) => new Date(2024, 0, 7 + d).toLocaleDateString(localeTag(), { weekday: 'short' })).join(' ');
  return `${names} ${times}`;
}

export default function BotSettings() {
  const t = useTheme();
  const { t: tr } = useT();
  const insets = useSafeAreaInsets();
  const top = useHeaderSpace();
  const { id } = useLocalSearchParams<{ id: string }>();
  const bot = useClassify((s) => s.bots[id]);
  const pinned = useClassify((s) => s.pins.includes(id));
  const conversations = useClassify((s) => s.conversations);
  const main = useMemo(() => Object.values(conversations).find((c) => c.bot === id && c.kind === 'main'), [conversations, id]);

  const models = useServer('model.list', {});
  const defaults = useServer('settings.get', {});
  const accounts = useServer('account.list', {});
  const soul = useServer('bot.soul.get', { id });
  const routines = useServer('routine.list', { bot: id });
  const files = useServer('bot.files.list', { bot: id });
  const [busy, setBusy] = useState(false);
  const [sheet, setSheet] = useState<Sheet | null>(null);

  useFocusEffect(
    useCallback(() => {
      routines.reload();
    }, [routines.reload]),
  );

  if (!bot) return <View style={{ flex: 1, backgroundColor: t.pane }} />;

  const look = resolveAvatar(bot.id, bot.appearance);
  const primary = bot.chain[0];
  const modelAccount = primary
    ? (primary.account ??
      models.data?.accounts.find((a) => a.models.some((m) => m.id === primary.model))?.account)
    : undefined;
  const modelInfo = primary
    ? models.data?.accounts.find((a) => a.account === modelAccount)?.models.find((m) => m.id === primary.model)
    : undefined;
  const efforts = modelInfo?.efforts ?? [];

  const later = (next: Sheet) => setTimeout(() => setSheet(next), 320);
  const failed = (e: unknown) => later({ title: tr('settings.saveFailed', { message: message(e) }), actions: [] });

  const save = async (patch: BotPatch) => {
    setBusy(true);
    try {
      await updateBot(bot.id, patch);
    } catch (e) {
      failed(e);
    } finally {
      setBusy(false);
    }
  };

  const rename = () =>
    setSheet({
      title: tr('bot.rename'),
      input: { initial: bot.name, placeholder: tr('bot.name'), submit: tr('common.save'), onSubmit: (name) => void save({ name }) },
      actions: [],
    });

  const choosePermission = (value: string) => {
    if (value === DEFAULT) return void save({ permission: null });
    const permission = value as PermissionMode;
    if (permission !== 'full') return void save({ permission });
    setSheet({
      title: tr('settings.permission.full'),
      message: tr('settings.permission.fullConfirm'),
      actions: [{ label: tr('settings.permission.full'), destructive: true, onPress: () => void save({ permission, confirm: 'full-access' }) }],
    });
  };

  const routineMenu = (routine: Routine) =>
    setSheet({
      title: routine.name,
      message: routine.prompt,
      actions: [
        {
          label: tr('bot.routineRun'),
          icon: Play,
          onPress: () =>
            void call('routine.run', { id: routine.id, key: key() })
              .then(() => later({ title: tr('bot.routineStarted', { name: routine.name }), actions: [] }))
              .catch(failed),
        },
        {
          label: tr('bot.routineDelete'),
          icon: Trash2,
          destructive: true,
          onPress: () =>
            later({
              title: tr('bot.routineDeleteTitle', { name: routine.name }),
              message: tr('bot.routineDeleteBody'),
              actions: [
                {
                  label: tr('bot.routineDelete'),
                  icon: Trash2,
                  destructive: true,
                  onPress: () =>
                    void deleteRoutine(routine.id).then(
                      () =>
                        routines.set({
                          routines: (routines.data?.routines ?? []).filter((item) => item.id !== routine.id),
                        }),
                      (e: unknown) =>
                        later({ title: tr('bot.routineDeleteFailed', { message: message(e) }), actions: [] }),
                    ),
                },
              ],
            }),
        },
      ],
    });

  const toggleRoutine = async (routine: Routine, enabled: boolean) => {
    if (!routines.data) return;
    routines.set({ routines: routines.data.routines.map((r) => (r.id === routine.id ? { ...r, enabled } : r)) });
    try {
      await call('routine.update', { id: routine.id, key: key(), enabled });
    } catch (e) {
      routines.reload();
      failed(e);
    }
  };

  const confirmDelete = () =>
    setSheet({
      header: <BotAvatar botId={bot.id} appearance={bot.appearance} size={56} />,
      title: tr('home.deleteBotTitle', { name: bot.name }),
      message: tr('home.deleteBotBody'),
      actions: [
        {
          label: tr('bot.delete'),
          icon: Trash2,
          destructive: true,
          onPress: () =>
            void deleteBot(bot.id).then(() => {
              router.dismissAll();
              router.replace('/');
            }, failed),
        },
      ],
    });

  const permissionDefault = defaults.data ? tr(`settings.permission.${defaults.data.permission}`) : null;
  const soulSections = soul.data?.sections;
  const refresh = () => (models.reload(), defaults.reload(), soul.reload(), routines.reload(), files.reload());

  return (
    <View style={{ flex: 1, backgroundColor: t.pane }}>
      <ScrollView
        contentContainerStyle={{ paddingTop: top, paddingBottom: insets.bottom + 32, paddingHorizontal: 16, gap: 24 }}
        refreshControl={<RefreshControl refreshing={false} onRefresh={refresh} tintColor={t.textTertiary} progressViewOffset={top} />}
      >
        <View style={styles.hero}>
          <BotAvatar botId={bot.id} appearance={bot.appearance} size={104} />
          <Pressable onPress={rename} hitSlop={8}>
            <Text variant="title2" weight="bold" style={{ textAlign: 'center' }}>
              {bot.name}
            </Text>
          </Pressable>
          {bot.appearance.role ? (
            <Text variant="subhead" tone="secondary">
              {bot.appearance.role}
            </Text>
          ) : null}
          <View style={styles.heroActions}>
            {main ? (
              <Pill label={tr('bot.openChat')} onPress={() => router.push({ pathname: '/chat/[id]', params: { id: main.id } })} icon={MessageCircle} />
            ) : null}
            <Pill label={tr('bot.edit')} onPress={rename} />
          </View>
        </View>

        <Card>
          <SwitchRow label={tr('bot.pinned')} value={pinned} onChange={() => void togglePin(bot.id).catch(failed)} />
        </Card>

        <Card title={tr('bot.look')}>
          <View style={styles.pickers}>
            <View style={styles.grid}>
              {AVATAR_IDS.map((shape) => {
                const on = shape === look.id;
                return (
                  <Pressable
                    key={shape}
                    disabled={busy}
                    onPress={() => !on && void save({ appearance: { ...bot.appearance, avatar: shape } })}
                    style={[styles.shape, { borderColor: on ? t.accentBlue : 'transparent', backgroundColor: on ? t.elevatedHover : 'transparent' }]}
                  >
                    <BotAvatar botId={bot.id} appearance={{ ...bot.appearance, avatar: shape }} size={44} />
                  </Pressable>
                );
              })}
            </View>
            <View style={styles.swatches}>
              {AVATAR_COLORS.map((c) => {
                const on = c.slot === look.color.slot;
                return (
                  <Pressable
                    key={c.slot}
                    disabled={busy}
                    onPress={() => !on && void save({ appearance: { ...bot.appearance, color: c.body } })}
                    style={[styles.swatch, { backgroundColor: c.body, borderColor: on ? t.text : t.border }]}
                  >
                    {on ? <Check size={16} color={c.eye} strokeWidth={3} /> : null}
                  </Pressable>
                );
              })}
            </View>
          </View>
        </Card>

        <Card title={tr('bot.model')}>
          <Row
            label={modelInfo?.label ?? modelInfo?.name ?? primary?.model ?? tr('bot.modelDefault')}
            detail={[primary ? (accounts.data?.accounts.find((a) => a.id === modelAccount)?.label ?? modelAccount) : null, bot.chain.length > 1 ? tr('bot.fallbacks', { count: bot.chain.length - 1 }) : null].filter(Boolean).join(' · ') || null}
            onPress={() => router.push({ pathname: '/bot/model', params: { id: bot.id } })}
          />
        </Card>

        {efforts.length > 0 ? (
          <Card title={tr('bot.effort')}>
            <Options
              value={bot.effort ?? DEFAULT}
              busy={busy}
              onChange={(v) => void save({ effort: v === DEFAULT ? null : v })}
              options={[{ value: DEFAULT, label: tr('bot.useDefault') }, ...efforts.map((e) => ({ value: e, label: e }))]}
            />
          </Card>
        ) : null}

        <Card title={tr('bot.permission')}>
          <Options
            value={bot.permission ?? DEFAULT}
            busy={busy}
            onChange={choosePermission}
            options={[
              { value: DEFAULT, label: tr('bot.useDefault'), detail: permissionDefault ? tr('bot.useDefaultDetail', { value: permissionDefault }) : undefined },
              ...PERMISSIONS.map((p) => ({ value: p, label: tr(`settings.permission.${p}`) })),
            ]}
          />
        </Card>

        <Card title={tr('bot.handoff')}>
          <Options
            value={bot.handoff ?? DEFAULT}
            busy={busy}
            onChange={(v) => void save({ handoff: v === DEFAULT ? null : (v as HandoffMode) })}
            options={[
              {
                value: DEFAULT,
                label: tr('bot.useDefault'),
                detail: defaults.data?.handoff ? tr('bot.useDefaultDetail', { value: tr(`bot.handoff.${defaults.data.handoff.default}`) }) : undefined,
              },
              ...HANDOFFS.map((h) => ({ value: h, label: tr(`bot.handoff.${h}`) })),
            ]}
          />
          {(bot.handoff ?? defaults.data?.handoff?.default ?? 'ask') === 'ask' ? (
            <SwitchRow
              label={tr('bot.handoffCountdown', { seconds: defaults.data?.handoff?.afterSeconds ?? HANDOFF_SECONDS_DEFAULT })}
              value={bot.handoffCountdown !== false}
              disabled={busy}
              onChange={(handoffCountdown) => void save({ handoffCountdown })}
            />
          ) : null}
        </Card>

        <Card title={tr('bot.routines')} footer={routines.data?.routines.length === 0 ? tr('bot.routinesEmpty') : undefined}>
          {(routines.data?.routines ?? []).map((routine) => (
            <Row
              key={routine.id}
              label={routine.name}
              detail={[scheduleText(routine.schedule, tr), routine.enabled && routine.nextRunAt ? tr('bot.routineNext', { time: shortTime(routine.nextRunAt) }) : null]
                .filter(Boolean)
                .join(' · ')}
              chevron={false}
              onPress={() => routineMenu(routine)}
              right={<SwitchInline value={routine.enabled} onChange={(v) => void toggleRoutine(routine, v)} />}
            />
          ))}
          <Row
            icon={Plus}
            tint={t.accentBlue}
            label={tr('bot.routineAdd')}
            chevron={false}
            onPress={() => router.push({ pathname: '/bot/routine', params: { id: bot.id } })}
          />
        </Card>
        <LoadState loading={routines.loading && !routines.data} error={routines.error} onRetry={routines.reload} retryLabel={tr('common.retry')} />

        <Card title={tr('bot.files')} footer={files.data?.files.length === 0 ? tr('bot.filesEmpty') : undefined}>
          {(files.data?.files ?? []).slice(0, 30).map((file) => (
            <Row
              key={file.path}
              icon={FileText}
              tint="#8e8e93"
              label={file.path.split('/').pop() ?? file.path}
              detail={`${file.path.includes('/') ? `${file.path.slice(0, file.path.lastIndexOf('/'))} · ` : ''}${shortTime(file.modifiedAt)}`}
              onPress={() => router.push({ pathname: '/bot/file', params: { id: bot.id, path: file.path } })}
            />
          ))}
        </Card>
        <LoadState loading={files.loading && !files.data} error={files.error} onRetry={files.reload} retryLabel={tr('common.retry')} />

        <Card title={tr('bot.soul')} footer={tr('bot.soulNote')}>
          {soulSections
            ? SOUL_SECTIONS.map((section) => (
                <View key={section} style={styles.soul}>
                  <Text variant="footnote" weight="semibold" tone="tertiary">
                    {tr(`bot.soul.${section}`)}
                  </Text>
                  <SelectableText
                    variant="subhead"
                    tone={soulSections[section] ? 'primary' : 'tertiary'}
                    text={soulSections[section]?.trim() || tr('bot.soulEmpty')}
                  />
                </View>
              ))
            : null}
        </Card>
        <LoadState loading={soul.loading && !soul.data} error={soul.error} onRetry={soul.reload} retryLabel={tr('common.retry')} />

        <Card>
          <Row icon={Trash2} tint={t.danger} label={tr('bot.delete')} danger onPress={confirmDelete} />
        </Card>
      </ScrollView>
      <FloatingHeader title={tr('bot.title')} />
      <ActionSheet sheet={sheet} onClose={() => setSheet(null)} />
    </View>
  );
}

function Pill({ label, onPress, icon: Icon }: { label: string; onPress: () => void; icon?: typeof Check }) {
  const t = useTheme();
  return (
    <Pressable onPress={onPress} style={({ pressed }) => [styles.pill, { backgroundColor: pressed ? t.elevatedHover : t.elevated }]}>
      {Icon ? <Icon size={16} color={t.text} /> : null}
      <Text variant="subhead" weight="semibold">
        {label}
      </Text>
    </Pressable>
  );
}

function SwitchInline({ value, onChange }: { value: boolean; onChange: (v: boolean) => void }) {
  const t = useTheme();
  return <Switch value={value} onValueChange={onChange} trackColor={{ true: t.success }} style={{ marginLeft: 4 }} />;
}

const styles = StyleSheet.create({
  hero: { alignItems: 'center', gap: 8 },
  heroActions: { flexDirection: 'row', gap: 10, marginTop: 6 },
  pill: { flexDirection: 'row', alignItems: 'center', gap: 6, height: 38, paddingHorizontal: 16, borderRadius: radius.pill },
  pickers: { padding: 14, gap: 16 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', rowGap: 8 },
  shape: { width: '15%', aspectRatio: 1, alignItems: 'center', justifyContent: 'center', borderRadius: radius.lg, borderWidth: 2 },
  swatches: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', rowGap: 10 },
  swatch: { width: 30, height: 30, borderRadius: 15, borderWidth: 2, alignItems: 'center', justifyContent: 'center' },
  soul: { paddingHorizontal: 16, paddingVertical: 12, gap: 4 },
});
