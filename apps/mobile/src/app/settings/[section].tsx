import { PermissionStatus } from 'expo';
import { router, useLocalSearchParams } from 'expo-router';
import { ArrowRightLeft, Fingerprint, Laptop, Link, LogOut, Monitor, Pencil, RefreshCw, Server, Smartphone, Terminal, Trash2 } from 'lucide-react-native';
import { useState, type ReactNode } from 'react';
import { Linking, Platform, RefreshControl, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ActionSheet, type Sheet } from '../../components/ActionSheet';
import { FloatingHeader, useHeaderSpace } from '../../components/FloatingHeader';
import { Card, LoadState, Meter, Options, Row, StatusDot, SwitchRow } from '../../components/SettingsUI';
import { Text } from '../../components/Text';
import { useTheme } from '../../components/theme';
import { localeTag, setLanguagePreference, useT, type LanguagePreference, type T } from '../../i18n';
import { setThemePreference, useThemePreference, type ThemePreference } from '../../lib/prefs';
import { setNotifications, setPreview, usePush } from '../../lib/push';
import { call, key, useServer } from '../../lib/server';
import { changeAddress, reconnect, renameThisDevice, unpair, useClassify } from '../../lib/store';
import { shortTime } from '../../lib/time';
import { speechDevice } from '../../lib/voiceNative';
import { engineDetail, gpuTtsView, onDeviceSpeechView, type VoiceTone } from '../../lib/voiceSettings';
import type { Account, Device, PermissionMode, VoiceEngineState } from '../../protocol';
import type { Section } from './index';

const SECTIONS: Record<Section, () => ReactNode> = {
  general: General,
  notifications: Notifications,
  models: Models,
  usage: Usage,
  memory: Memory,
  websearch: WebSearch,
  teamrouting: TeamRouting,
  voice: Voice,
  connection: Connection,
  devices: Devices,
  connectors: Connectors,
};

export default function SettingsSection() {
  const t = useTheme();
  const { t: tr } = useT();
  const { section } = useLocalSearchParams<{ section: Section }>();
  const Body = SECTIONS[section] ?? General;
  return (
    <View style={{ flex: 1, backgroundColor: t.pane }}>
      <Body />
      <FloatingHeader title={tr(`settings.section.${SECTIONS[section] ? section : 'general'}`)} />
    </View>
  );
}

function Page({ children, onRefresh, refreshing = false }: { children: ReactNode; onRefresh?: () => void; refreshing?: boolean }) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const top = useHeaderSpace();
  return (
    <ScrollView
      contentContainerStyle={{ paddingTop: top, paddingBottom: insets.bottom + 32, paddingHorizontal: 16, gap: 24 }}
      refreshControl={onRefresh ? <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={t.textTertiary} progressViewOffset={top} /> : undefined}
    >
      {children}
    </ScrollView>
  );
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

function General() {
  const { t: tr, preference } = useT();
  const theme = useThemePreference();
  const name = useClassify((s) => s.pairing?.name);
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const rename = () =>
    setSheet({
      title: tr('settings.deviceNameRename'),
      input: {
        initial: name ?? '',
        placeholder: tr('pair.namePlaceholder'),
        submit: tr('common.save'),
        onSubmit: (next) =>
          void renameThisDevice(next).catch((e: unknown) =>
            setTimeout(() => setSheet({ title: tr('settings.saveFailed', { message: message(e) }), actions: [] }), 320),
          ),
      },
      actions: [],
    });
  return (
    <Page>
      <Card title={tr('settings.deviceName')} footer={tr('settings.deviceNameDescription')}>
        <Row icon={Smartphone} tint="#5e5ce6" label={name || tr('devices.thisPhone')} value={name ? null : tr('common.none')} onPress={rename} />
      </Card>
      <Card title={tr('settings.language')} footer={tr('settings.languageDescription')}>
        <Options<LanguagePreference>
          value={preference}
          onChange={setLanguagePreference}
          options={(['system', 'ko', 'en'] as const).map((v) => ({ value: v, label: tr(`settings.language.${v}`) }))}
        />
      </Card>
      <Card title={tr('settings.theme')}>
        <Options<ThemePreference>
          value={theme}
          onChange={setThemePreference}
          options={(['system', 'light', 'dark'] as const).map((v) => ({ value: v, label: tr(`settings.theme.${v}`) }))}
        />
      </Card>
      <ActionSheet sheet={sheet} onClose={() => setSheet(null)} />
    </Page>
  );
}

function Notifications() {
  const { t: tr } = useT();
  const push = usePush();
  const blocked = push.permission === PermissionStatus.DENIED;
  const on = push.enabled && !blocked;
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const toggle = (next: boolean) => {
    if (next && blocked) {
      setSheet({
        title: tr('notifications.blocked'),
        message: tr('notifications.blockedBody'),
        actions: [{ label: tr('notifications.openSettings'), onPress: () => void Linking.openSettings() }],
      });
      return;
    }
    void setNotifications(next);
  };
  return (
    <Page>
      <Card>
        <SwitchRow label={tr('notifications.show')} detail={tr('notifications.showHint')} value={on} onChange={toggle} />
        <SwitchRow
          label={tr('notifications.preview')}
          detail={tr('notifications.previewHint')}
          value={push.preview}
          disabled={!on}
          onChange={(preview) => void setPreview(preview)}
        />
      </Card>
      <ActionSheet sheet={sheet} onClose={() => setSheet(null)} />
    </Page>
  );
}

const PERMISSIONS: PermissionMode[] = ['read-only', 'guarded', 'workspace', 'full'];

function accountKind(account: Account): string {
  if (account.kind === 'api-key') return account.provider;
  if (account.kind === 'subscription') return account.engine;
  return 'chatgpt';
}

function accountColor(status: Account['status'], t: ReturnType<typeof useTheme>): string {
  if (status === 'ok' || status === 'signed-in') return t.success;
  if (status === 'unknown') return t.textTertiary;
  return t.danger;
}

function Models() {
  const t = useTheme();
  const { t: tr } = useT();
  const settings = useServer('settings.get', {});
  const accounts = useServer('account.list', {});
  const models = useServer('model.list', {});
  const [busy, setBusy] = useState(false);
  const [sheet, setSheet] = useState<Sheet | null>(null);

  const update = async (patch: Omit<Parameters<typeof call<'settings.update'>>[1], 'key'>) => {
    setBusy(true);
    try {
      const next = await call('settings.update', { key: key(), ...patch });
      settings.set({ ...settings.data, ...next } as NonNullable<typeof settings.data>);
    } catch (e) {
      setSheet({ title: tr('settings.saveFailed', { message: message(e) }), actions: [] });
    } finally {
      setBusy(false);
    }
  };

  const choosePermission = (permission: PermissionMode) => {
    if (permission !== 'full') return void update({ permission });
    setSheet({
      title: tr('settings.permission.full'),
      message: tr('settings.permission.fullConfirm'),
      actions: [{ label: tr('settings.permission.full'), destructive: true, onPress: () => void update({ permission, confirm: 'full-access' }) }],
    });
  };

  const countOf = (id: string) => models.data?.accounts.find((m) => m.account === id)?.models.length;
  const refreshModels = async () => {
    try {
      await call('model.refresh', { key: key() });
      models.reload();
    } catch (e) {
      setSheet({ title: tr('settings.saveFailed', { message: message(e) }), actions: [] });
    }
  };

  return (
    <Page onRefresh={() => (settings.reload(), accounts.reload(), models.reload())}>
      <Card title={tr('settings.defaults')}>
        {settings.data ? (
          <Options<PermissionMode>
            value={settings.data.permission}
            busy={busy}
            onChange={choosePermission}
            options={PERMISSIONS.map((p) => ({ value: p, label: tr(`settings.permission.${p}`) }))}
          />
        ) : null}
        {settings.data ? <Row label={tr('settings.effort')} value={settings.data.effort ?? tr('settings.effort.auto')} /> : null}
        {settings.data?.resume !== undefined ? (
          <SwitchRow label={tr('settings.resume')} value={settings.data.resume} disabled={busy} onChange={(resume) => void update({ resume })} />
        ) : null}
      </Card>
      <LoadState loading={settings.loading && !settings.data} error={settings.error && tr('settings.loadFailed', { message: settings.error })} onRetry={settings.reload} retryLabel={tr('common.retry')} />

      <Card title={tr('settings.accounts')}>
        {(accounts.data?.accounts ?? []).map((account) => {
          const count = countOf(account.id);
          return (
            <Row
              key={account.id}
              label={account.label}
              detail={[accountKind(account), tr(`account.status.${account.status}`), count !== undefined ? tr('settings.models.count', { count }) : null].filter(Boolean).join(' · ')}
              right={<StatusDot color={accountColor(account.status, t)} />}
            />
          );
        })}
        {accounts.data ? <Row icon={RefreshCw} tint={t.accentBlue} label={tr('settings.models.refresh')} chevron={false} onPress={refreshModels} /> : null}
      </Card>
      <LoadState
        loading={accounts.loading && !accounts.data}
        error={accounts.error && tr('settings.loadFailed', { message: accounts.error })}
        empty={accounts.data?.accounts.length === 0 && tr('settings.accounts.empty')}
        onRetry={accounts.reload}
        retryLabel={tr('common.retry')}
      />
      <ActionSheet sheet={sheet} onClose={() => setSheet(null)} />
    </Page>
  );
}

function Usage() {
  const { t: tr } = useT();
  const usage = useServer('usage.list', {});
  const [refreshing, setRefreshing] = useState(false);
  const refresh = async () => {
    setRefreshing(true);
    try {
      usage.set(await call('usage.list', { refresh: true }));
    } catch {
      usage.reload();
    } finally {
      setRefreshing(false);
    }
  };
  return (
    <Page onRefresh={refresh} refreshing={refreshing}>
      {(usage.data?.agents ?? []).map((agent, i) => (
        <Card key={`${agent.agent}-${agent.device}-${i}`} title={[agent.name ?? agent.agent, agent.plan, agent.device].filter(Boolean).join(' · ')}>
          {agent.limits.map((limit) => (
            <View key={limit.name} style={{ paddingHorizontal: 16, paddingVertical: 12, gap: 8 }}>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                <Text variant="callout" weight="medium">
                  {limit.name}
                </Text>
                <Text variant="callout" tone="secondary">
                  {Math.round(limit.usedPercent)}%
                </Text>
              </View>
              <Meter percent={limit.usedPercent} />
              {limit.resetsAt ? (
                <Text variant="footnote" tone="tertiary">
                  {tr('usage.resets', { time: resetTime(limit.resetsAt) })}
                </Text>
              ) : null}
            </View>
          ))}
          {agent.unknown || agent.offline ? <Row label={agent.offline ? tr('usage.offline') : (agent.unknown ?? '')} /> : null}
        </Card>
      ))}
      {usage.data ? (
        <Text variant="footnote" tone="tertiary" style={{ textAlign: 'center' }}>
          {tr('usage.checked', { time: shortTime(usage.data.checkedAt) })}
        </Text>
      ) : null}
      <LoadState
        loading={usage.loading && !usage.data}
        error={usage.error && tr('settings.loadFailed', { message: usage.error })}
        empty={usage.data?.agents.length === 0 && tr('usage.empty')}
        onRetry={usage.reload}
        retryLabel={tr('common.retry')}
      />
    </Page>
  );
}

function resetTime(iso: string): string {
  const d = new Date(iso);
  const hours = (d.getTime() - Date.now()) / 3_600_000;
  const time = d.toLocaleTimeString(localeTag(), { hour: 'numeric', minute: '2-digit' });
  return hours < 24 ? time : `${d.toLocaleDateString(localeTag(), { month: 'short', day: 'numeric' })} ${time}`;
}

function Memory() {
  const { t: tr } = useT();
  const settings = useServer('settings.get', {});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async (patch: { soulApply?: 'auto' | 'approve'; handoff?: { default: 'ask' | 'auto' } }) => {
    setBusy(true);
    setError(null);
    try {
      const next = await call('settings.update', { key: key(), ...patch });
      settings.set({ ...settings.data, ...next } as NonNullable<typeof settings.data>);
    } catch (e) {
      setError(tr('settings.saveFailed', { message: message(e) }));
    } finally {
      setBusy(false);
    }
  };
  const data = settings.data;
  return (
    <Page onRefresh={settings.reload}>
      {data ? (
        <>
          <Card title={tr('memory.apply')} footer={tr('memory.description')}>
            <Options
              value={data.soulApply ?? 'approve'}
              busy={busy}
              onChange={(soulApply) => void save({ soulApply })}
              options={[
                { value: 'approve' as const, label: tr('memory.apply.approve') },
                { value: 'auto' as const, label: tr('memory.apply.auto') },
              ]}
            />
          </Card>
          <Card title={tr('memory.handoff')}>
            <Options
              value={data.handoff?.default ?? 'ask'}
              busy={busy}
              onChange={(value) => void save({ handoff: { default: value } })}
              options={[
                { value: 'ask' as const, label: tr('memory.handoff.ask') },
                { value: 'auto' as const, label: tr('memory.handoff.auto') },
              ]}
            />
          </Card>
        </>
      ) : null}
      {error ? (
        <Text variant="footnote" tone="danger" style={{ textAlign: 'center' }}>
          {error}
        </Text>
      ) : null}
      <LoadState loading={settings.loading && !data} error={settings.error && tr('settings.loadFailed', { message: settings.error })} onRetry={settings.reload} retryLabel={tr('common.retry')} />
    </Page>
  );
}

function WebSearch() {
  const t = useTheme();
  const { t: tr } = useT();
  const state = useServer('websearch.get', {});
  return (
    <Page onRefresh={state.reload}>
      {state.data ? (
        <Card footer={tr('websearch.hint')}>
          {state.data.providers.map((p) => (
            <Row
              key={p.provider}
              label={p.provider}
              detail={p.ready ? tr('websearch.usage', { today: p.today, month: p.month }) : tr('websearch.notSet')}
              value={p.last4 ? `•••• ${p.last4}` : null}
              mono
              right={<StatusDot color={p.ready ? t.success : t.textTertiary} />}
            />
          ))}
        </Card>
      ) : null}
      <LoadState loading={state.loading && !state.data} error={state.error && tr('settings.loadFailed', { message: state.error })} onRetry={state.reload} retryLabel={tr('common.retry')} />
    </Page>
  );
}

function TeamRouting() {
  const t = useTheme();
  const { t: tr } = useT();
  const state = useServer('typesafe.get', {});
  const color = state.data?.status === 'set' ? t.success : state.data?.status === 'invalid' ? t.danger : t.textTertiary;
  return (
    <Page onRefresh={state.reload}>
      {state.data ? (
        <Card footer={tr('typesafe.description')}>
          <Row label={tr('typesafe.key')} detail={tr(`typesafe.status.${state.data.status}`)} value={state.data.last4 ? `•••• ${state.data.last4}` : null} mono right={<StatusDot color={color} />} />
        </Card>
      ) : null}
      <LoadState loading={state.loading && !state.data} error={state.error && tr('settings.loadFailed', { message: state.error })} onRetry={state.reload} retryLabel={tr('common.retry')} />
    </Page>
  );
}

function Voice() {
  const t = useTheme();
  const { t: tr } = useT();
  const state = useServer('voice.status', {});
  const onDevice = onDeviceSpeechView(Platform.OS, Platform.Version, speechDevice?.available() === true, tr);
  const gpu = state.data?.gpu ? gpuTtsView(state.data.gpu, tr) : null;
  const toneColor = (tone: VoiceTone) =>
    tone === 'success' ? t.success : tone === 'warning' ? t.warn : tone === 'danger' ? t.danger : t.textTertiary;
  const engines = (list: readonly VoiceEngineState[] | undefined) =>
    (list ?? []).map((e) => (
      <Row
        key={`${e.engine}-${e.backend}`}
        label={e.engine}
        detail={engineDetail(e, tr)}
        right={<StatusDot color={e.ready ? t.success : t.textTertiary} />}
      />
    ));
  return (
    <Page onRefresh={state.reload}>
      {onDevice ? (
        <Card title={tr('voice.onDevice.title')}>
          <Row
            label={onDevice.label}
            detail={onDevice.detail}
            right={<StatusDot color={toneColor(onDevice.tone)} />}
          />
        </Card>
      ) : null}
      {state.data ? (
        <>
          <Card title={tr('voice.stt')}>{engines(state.data.stt)}</Card>
          {state.data.tts?.length ? <Card title={tr('voice.tts')}>{engines(state.data.tts)}</Card> : null}
          {gpu ? (
            <Card title={tr('voice.gpuTts')}>
              <Row label={gpu.label} detail={gpu.detail} right={<StatusDot color={toneColor(gpu.tone)} />} />
              {gpu.percent !== null ? (
                <View style={{ paddingHorizontal: 16, paddingBottom: 12 }}>
                  <Meter percent={gpu.percent} />
                </View>
              ) : null}
            </Card>
          ) : null}
          <Card footer={tr('voice.cliHint')}>
            <Row label={tr('voice.gpu')} value={state.data.gpuServer ?? tr('common.none')} />
          </Card>
        </>
      ) : null}
      <LoadState loading={state.loading && !state.data} error={state.error && tr('settings.loadFailed', { message: state.error })} onRetry={state.reload} retryLabel={tr('common.retry')} />
    </Page>
  );
}

function Connection() {
  const t = useTheme();
  const { t: tr } = useT();
  const pairing = useClassify((s) => s.pairing);
  const kind = useClassify((s) => s.connection?.kind);
  const moved = useClassify((s) => (s.connection?.kind === 'refused' ? s.connection.moved : null));
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const dot = kind === 'connected' ? t.success : kind === 'refused' ? t.danger : t.warn;
  const host = pairing?.url.replace(/^wss?:\/\//, '').replace(/\/$/, '') ?? '-';
  const switchTo = (url: string) =>
    void changeAddress(url).then((failure) => {
      if (failure !== null) setTimeout(() => setSheet({ title: tr('settings.connection.addressFailed', { message: failure }), actions: [] }), 320);
    });
  const editAddress = () =>
    setSheet({
      title: tr('settings.connection.changeAddress'),
      input: {
        initial: moved?.address ?? pairing?.url ?? 'wss://',
        placeholder: 'wss://classify.example.com',
        submit: tr('common.save'),
        onSubmit: (value) => {
          const address = value.trim().replace(/\/+$/, '');
          switchTo(/^wss?:\/\//.test(address) ? address : `wss://${address}`);
        },
      },
      actions: [],
    });
  const confirmUnpair = () =>
    setSheet({
      title: tr('settings.connection.unpairTitle'),
      message: tr('settings.connection.unpairBody'),
      actions: [
        {
          label: tr('settings.connection.unpair'),
          icon: LogOut,
          destructive: true,
          onPress: async () => {
            await unpair();
            router.replace('/pair');
          },
        },
      ],
    });
  return (
    <Page>
      <Card>
        <Row label={tr('settings.connection.status')} value={kind ? tr(`state.${kind}`) : '-'} right={<StatusDot color={dot} />} />
        <Row icon={Server} tint="#1884fc" label={tr('settings.connection.server')} value={host} />
        <Row icon={Fingerprint} tint="#8e8e93" label={tr('settings.connection.deviceId')} value={pairing?.device ? `${pairing.device.slice(0, 10)}…` : '-'} mono />
        <Row icon={RefreshCw} tint="#30c95c" label={tr('settings.connection.reconnect')} chevron={false} onPress={reconnect} />
        <Row icon={Link} tint="#1884fc" label={tr('settings.connection.changeAddress')} onPress={editAddress} />
      </Card>
      {moved ? (
        <Card
          footer={tr('settings.connection.movedFooter', {
            name: moved.name,
            date: new Date(moved.at).toLocaleDateString(localeTag(), { month: 'short', day: 'numeric' }),
          })}
        >
          {moved.address ? (
            <Row
              icon={ArrowRightLeft}
              tint="#30c95c"
              label={tr('settings.connection.switchTo', { address: moved.address.replace(/^wss?:\/\//, '') })}
              chevron={false}
              onPress={() => switchTo(moved.address ?? '')}
            />
          ) : null}
        </Card>
      ) : null}
      <Card footer={tr('settings.connection.unpairFooter')}>
        <Row icon={LogOut} tint={t.danger} label={tr('settings.connection.unpair')} danger onPress={confirmUnpair} />
      </Card>
      <ActionSheet sheet={sheet} onClose={() => setSheet(null)} />
    </Page>
  );
}

const DEVICE_ICON = { primary: Server, joined: Monitor, client: Smartphone, ssh: Terminal } as const;

function deviceDetail(device: Device, tr: T): string {
  const parts: string[] = [tr(`devices.kind.${device.kind}`)];
  if (device.state === 'online') parts.push(tr('devices.online'));
  else if (device.lastSeenAt) parts.push(tr('devices.lastSeen', { time: shortTime(device.lastSeenAt) }));
  else if (device.state === 'offline') parts.push(tr('devices.offline'));
  if (device.version) parts.push(`v${device.version}`);
  return parts.join(' · ');
}

function Devices() {
  const t = useTheme();
  const { t: tr } = useT();
  const me = useClassify((s) => s.pairing?.device);
  const devices = useServer('device.list', {});
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const fail = (e: unknown) => setTimeout(() => setSheet({ title: tr('settings.saveFailed', { message: message(e) }), actions: [] }), 320);

  const rename = (device: Device) =>
    setSheet({
      title: tr('devices.rename'),
      input: {
        initial: device.name,
        placeholder: tr('devices.renamePrompt'),
        submit: tr('common.save'),
        onSubmit: (name) =>
          void (device.id === me ? renameThisDevice(name) : call('device.rename', { id: device.id, name, key: key() })).then(devices.reload, fail),
      },
      actions: [],
    });

  const revoke = (device: Device) =>
    setSheet({
      title: tr('devices.revokeTitle', { name: device.name }),
      message: tr('devices.revokeBody'),
      actions: [{ label: tr('devices.revoke'), icon: Trash2, destructive: true, onPress: () => void call('device.revoke', { id: device.id, key: key() }).then(devices.reload, fail) }],
    });

  const menu = (device: Device) =>
    setSheet({
      title: device.name,
      message: deviceDetail(device, tr),
      actions: [
        { label: tr('devices.rename'), icon: Pencil, onPress: () => setTimeout(() => rename(device), 320) },
        ...(device.id !== me && device.kind !== 'primary'
          ? [{ label: tr('devices.revoke'), icon: Trash2, destructive: true, onPress: () => setTimeout(() => revoke(device), 320) }]
          : []),
      ],
    });

  const list = (devices.data?.devices ?? []).filter((d) => !d.revoked);
  return (
    <Page onRefresh={devices.reload}>
      {list.length ? (
        <Card>
          {list.map((device) => (
            <Row
              key={device.id}
              icon={DEVICE_ICON[device.kind] ?? Laptop}
              tint={device.state === 'online' ? '#5e5ce6' : '#8e8e93'}
              label={device.id === me ? `${device.name} (${tr('devices.thisPhone')})` : device.name}
              detail={deviceDetail(device, tr)}
              right={<StatusDot color={device.state === 'online' ? t.success : t.textTertiary} />}
              chevron={false}
              onPress={() => menu(device)}
            />
          ))}
        </Card>
      ) : null}
      <LoadState loading={devices.loading && !devices.data} error={devices.error && tr('settings.loadFailed', { message: devices.error })} onRetry={devices.reload} retryLabel={tr('common.retry')} />
      <ActionSheet sheet={sheet} onClose={() => setSheet(null)} />
    </Page>
  );
}

function Connectors() {
  const t = useTheme();
  const { t: tr } = useT();
  const state = useServer('connector.list', {});
  const list = state.data?.connectors ?? [];
  return (
    <Page onRefresh={state.reload}>
      {list.length ? (
        <Card footer={tr('connectors.hint')}>
          {list.map((c) => {
            const problems = c.connections.filter((x) => x.state !== 'connected' && x.state !== 'loading').length;
            const detail = !c.enabled
              ? tr('connectors.disabled')
              : [tr('connectors.connections', { count: c.connections.length }), problems ? tr('connectors.state.problem') : null].filter(Boolean).join(' · ');
            const color = !c.enabled || c.connections.length === 0 ? t.textTertiary : problems ? t.warn : t.success;
            return <Row key={c.id} label={c.title} detail={detail} right={<StatusDot color={color} />} />;
          })}
        </Card>
      ) : null}
      <LoadState
        loading={state.loading && !state.data}
        error={state.error && tr('settings.loadFailed', { message: state.error })}
        empty={state.data?.connectors.length === 0 && tr('connectors.empty')}
        onRetry={state.reload}
        retryLabel={tr('common.retry')}
      />
    </Page>
  );
}
