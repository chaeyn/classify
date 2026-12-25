import { Download, Pencil, RefreshCw, Trash2 } from 'lucide-react-native';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { Platform, View } from 'react-native';
import { useT } from '../i18n';
import { useServer } from '../lib/server';
import {
  clearVoiceExternalKey,
  installVoice,
  removeVoiceExternalServer,
  saveVoiceExternalServer,
  setVoiceTtsVoice,
} from '../lib/settingsWrites';
import {
  VOICE_TTS_VOICE_IDS,
  voiceBuiltinView,
  voiceBusyInstalling,
  voiceGpuCanInstall,
  voiceTtsVoiceLabel,
  type SettingsTone,
  type VoiceTtsVoiceId,
} from '../lib/settingsForms';
import {
  engineDetail,
  gpuTtsView,
  onDeviceSpeechView,
  voiceLocaleOptions,
  type VoiceTone,
} from '../lib/voiceSettings';
import {
  getVoiceLocalePreference,
  subscribeVoiceLocale,
} from '../lib/voiceLanguage';
import { setVoiceLocalePreference } from '../lib/voiceLanguageRuntime';
import { speechDevice, supportedSpeechLocales } from '../lib/voiceNative';
import type { VoiceEngineState, VoiceInstallTarget } from '../protocol';
import { ActionSheet, type Sheet } from './ActionSheet';
import { FormSheet, type FormConfig } from './FormSheet';
import { SettingsPage, errorMessage } from './SettingsPage';
import { Card, LoadState, Meter, Options, Row, StatusDot } from './SettingsUI';
import { Text } from './Text';
import { useTheme, type Theme } from './theme';

function toneColor(tone: SettingsTone | VoiceTone, t: Theme): string {
  if (tone === 'success') return t.success;
  if (tone === 'danger') return t.danger;
  if (tone === 'warning') return t.warn;
  return t.textTertiary;
}

export function VoiceSettings() {
  const t = useTheme();
  const { t: tr } = useT();
  const state = useServer('voice.status', {});
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [form, setForm] = useState<FormConfig | null>(null);
  const [installingTarget, setInstallingTarget] = useState<VoiceInstallTarget | null>(null);
  const [busy, setBusy] = useState(false);
  const [supportedLocales, setSupportedLocales] = useState<string[]>([]);
  const localePreference = useSyncExternalStore(
    subscribeVoiceLocale,
    getVoiceLocalePreference,
    getVoiceLocalePreference,
  );

  const onDevice = onDeviceSpeechView(Platform.OS, Platform.Version, speechDevice?.available() === true, tr);
  const gpu = state.data?.gpu ? gpuTtsView(state.data.gpu, tr) : null;
  const builtin = voiceBuiltinView(state.data?.builtin, tr);
  const installing = voiceBusyInstalling(state.data);
  const reload = state.reload;

  useEffect(() => {
    if (!installing) return;
    const timer = setInterval(() => reload(), 2500);
    return () => clearInterval(timer);
  }, [installing, reload]);

  useEffect(() => {
    let live = true;
    void supportedSpeechLocales().then((locales) => {
      if (live) setSupportedLocales(locales);
    });
    return () => {
      live = false;
    };
  }, []);

  const later = (next: Sheet) => setTimeout(() => setSheet(next), 320);
  const fail = (error: unknown) => later({ title: tr('voice.external.failed', { error: errorMessage(error) }), actions: [] });

  const engines = (list: readonly VoiceEngineState[] | undefined) =>
    (list ?? []).map((e) => (
      <Row
        key={`${e.engine}-${e.backend}`}
        label={e.engine}
        detail={engineDetail(e, tr)}
        right={<StatusDot color={e.ready ? t.success : t.textTertiary} />}
      />
    ));

  const install = (target: VoiceInstallTarget) => {
    setInstallingTarget(target);
    void installVoice(target)
      .then(
        (next) => {
          state.set(next);
          setTimeout(() => reload(), 1200);
        },
        fail,
      )
      .finally(() => setInstallingTarget(null));
  };

  const changeVoice = (voice: VoiceTtsVoiceId) => {
    setBusy(true);
    void setVoiceTtsVoice(voice)
      .then((next) => state.set(next), fail)
      .finally(() => setBusy(false));
  };

  const externalUrl = state.data?.external?.url ?? state.data?.gpuServer ?? null;
  const keySaved = state.data?.external?.keySaved === true;
  const currentVoice: VoiceTtsVoiceId = (VOICE_TTS_VOICE_IDS as readonly string[]).includes(
    state.data?.ttsVoice ?? '',
  )
    ? (state.data?.ttsVoice as VoiceTtsVoiceId)
    : 'seoyeon';

  const openExternalForm = () => {
    setForm({
      title: tr('voice.external.editTitle'),
      fields: [
        {
          kind: 'text',
          key: 'url',
          label: tr('voice.external.address'),
          initial: externalUrl ?? '',
          placeholder: tr('voice.external.addressPlaceholder'),
          keyboardType: 'url',
        },
        {
          kind: 'secret',
          key: 'apiKey',
          label: tr('voice.external.key'),
          placeholder: tr('voice.external.keyPlaceholder'),
          hint: keySaved ? tr('voice.external.keySaved') : undefined,
        },
      ],
      submitLabel: tr('common.save'),
      onSubmit: async (values) => {
        try {
          const next = await saveVoiceExternalServer(values.url ?? '', values.apiKey ?? '', keySaved);
          state.set(next);
          return null;
        } catch (error) {
          return errorMessage(error);
        }
      },
    });
  };

  const removeExternal = () => {
    setBusy(true);
    void removeVoiceExternalServer()
      .then((next) => state.set(next), fail)
      .finally(() => setBusy(false));
  };

  const removeKey = () => {
    if (externalUrl === null) return;
    setBusy(true);
    void clearVoiceExternalKey(externalUrl)
      .then((next) => state.set(next), fail)
      .finally(() => setBusy(false));
  };

  const confirmRemoveExternal = () => {
    if (externalUrl === null) return;
    setSheet({
      title: tr('voice.external.removeTitle'),
      message: tr('voice.external.removeBody', { url: externalUrl }),
      actions: [{ label: tr('common.remove'), icon: Trash2, destructive: true, onPress: removeExternal }],
    });
  };

  return (
    <SettingsPage onRefresh={state.reload}>
      {onDevice ? (
        <Card title={tr('voice.onDevice.title')}>
          <Row
            label={onDevice.label}
            detail={onDevice.detail}
            right={<StatusDot color={toneColor(onDevice.tone, t)} />}
          />
        </Card>
      ) : null}
      <Card title={tr('voice.language')} footer={tr('voice.languageDescription')}>
        <Options<string>
          value={localePreference}
          onChange={setVoiceLocalePreference}
          options={voiceLocaleOptions(supportedLocales, tr)}
        />
      </Card>
      {state.data ? (
        <>
          <Card title={tr('voice.stt')}>{engines(state.data.stt)}</Card>
          {state.data.tts?.length ? <Card title={tr('voice.tts')}>{engines(state.data.tts)}</Card> : null}
          <Card title={tr('voice.ttsVoice')} footer={tr('voice.ttsVoiceDescription')}>
            <Options<VoiceTtsVoiceId>
              value={currentVoice}
              busy={busy}
              onChange={changeVoice}
              options={VOICE_TTS_VOICE_IDS.map((voice) => ({
                value: voice,
                label: voiceTtsVoiceLabel(voice, tr),
              }))}
            />
          </Card>
          <Card title={builtin.label} footer={tr('voice.builtin.description')}>
            <Row
              label={builtin.label}
              detail={builtin.detail}
              right={<StatusDot color={toneColor(builtin.tone, t)} />}
            />
            {builtin.percent !== null ? (
              <View style={{ paddingHorizontal: 16, paddingBottom: 12 }}>
                <Meter percent={builtin.percent} />
              </View>
            ) : null}
            {builtin.canInstall ? (
              <Row
                icon={Download}
                tint={t.accentBlue}
                label={
                  installingTarget === 'builtin'
                    ? tr('voice.builtin.installing')
                    : tr('voice.builtin.install')
                }
                chevron={false}
                onPress={installingTarget === null ? () => install('builtin') : undefined}
              />
            ) : null}
            <Row
              icon={RefreshCw}
              tint={t.textTertiary}
              label={tr('voice.checkAgain')}
              chevron={false}
              onPress={reload}
            />
          </Card>
          {gpu ? (
            <Card title={tr('voice.gpuTts')}>
              <Row label={gpu.label} detail={gpu.detail} right={<StatusDot color={toneColor(gpu.tone, t)} />} />
              {gpu.percent !== null ? (
                <View style={{ paddingHorizontal: 16, paddingBottom: 12 }}>
                  <Meter percent={gpu.percent} />
                </View>
              ) : null}
              {voiceGpuCanInstall(state.data.gpu) ? (
                <Row
                  icon={Download}
                  tint={t.accentBlue}
                  label={
                    installingTarget === 'gpu-tts'
                      ? tr('voice.builtin.installing')
                      : tr('voice.gpuInstall')
                  }
                  chevron={false}
                  onPress={installingTarget === null ? () => install('gpu-tts') : undefined}
                />
              ) : null}
            </Card>
          ) : null}
          <Card title={tr('voice.gpu')}>
            <Row
              icon={Pencil}
              tint={t.accentBlue}
              label={tr('voice.external.address')}
              value={externalUrl ?? tr('common.none')}
              onPress={busy ? undefined : openExternalForm}
            />
            {externalUrl !== null && keySaved ? (
              <Row
                label={tr('voice.external.key')}
                detail={tr('voice.external.keySaved')}
                right={<StatusDot color={t.success} />}
              />
            ) : null}
            {externalUrl !== null && keySaved ? (
              <Row
                icon={Trash2}
                tint={t.textTertiary}
                label={tr('voice.external.removeKey')}
                chevron={false}
                onPress={busy ? undefined : removeKey}
              />
            ) : null}
            {externalUrl !== null ? (
              <Row
                icon={Trash2}
                tint={t.danger}
                label={tr('common.remove')}
                danger
                chevron={false}
                onPress={busy ? undefined : confirmRemoveExternal}
              />
            ) : null}
          </Card>
          <Text variant="footnote" tone="tertiary" style={{ paddingHorizontal: 6 }}>
            {tr('voice.cliHint')}
          </Text>
        </>
      ) : null}
      <LoadState
        loading={state.loading && !state.data}
        error={state.error && tr('settings.loadFailed', { message: state.error })}
        onRetry={state.reload}
        retryLabel={tr('common.retry')}
      />
      <ActionSheet sheet={sheet} onClose={() => setSheet(null)} />
      <FormSheet form={form} onClose={() => setForm(null)} />
    </SettingsPage>
  );
}
