import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { FloatingHeader, useHeaderSpace } from '../../components/FloatingHeader';
import { PrimaryButton } from '../../components/FormUI';
import { errorMessage } from '../../components/SettingsPage';
import { Card, Options } from '../../components/SettingsUI';
import { Text } from '../../components/Text';
import { radius, useTheme } from '../../components/theme';
import { useT } from '../../i18n';
import { createRoutine } from '../../lib/routineActions';
import {
  WEEKDAYS,
  buildRoutineInput,
  defaultRoutineDraft,
  parseClockTime,
  toggleWeekday,
  type IntervalUnit,
  type RoutineDraft,
  type RoutineKind,
} from '../../lib/routineDraft';

const DAY_KEYS = [
  'routine.day.0',
  'routine.day.1',
  'routine.day.2',
  'routine.day.3',
  'routine.day.4',
  'routine.day.5',
  'routine.day.6',
] as const;

export default function NewRoutine() {
  const t = useTheme();
  const { t: tr } = useT();
  const insets = useSafeAreaInsets();
  const top = useHeaderSpace();
  const { id } = useLocalSearchParams<{ id: string }>();
  const [draft, setDraft] = useState<RoutineDraft>(() => defaultRoutineDraft());
  const [timeInput, setTimeInput] = useState('09:00');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const patch = (next: Partial<RoutineDraft>) => {
    setDraft((current) => ({ ...current, ...next }));
    setError(null);
  };

  const addTime = () => {
    const candidate = timeInput.trim();
    if (parseClockTime(candidate) === null) {
      setError(tr('routine.error.timeShape', { time: candidate }));
      return;
    }
    patch({ times: [...draft.times, candidate] });
  };

  const create = async () => {
    if (busy) return;
    const checked = buildRoutineInput(draft, Date.now(), tr);
    if (!checked.ok) {
      setError(checked.error);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await createRoutine(id ?? '', checked.value);
      router.back();
    } catch (caught) {
      setError(tr('routine.failed', { message: errorMessage(caught) }));
      setBusy(false);
    }
  };

  const inputStyle = [styles.input, { color: t.text, backgroundColor: t.cardInset }];

  return (
    <View style={{ flex: 1, backgroundColor: t.pane }}>
      <ScrollView
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        automaticallyAdjustKeyboardInsets
        contentContainerStyle={{ paddingTop: top, paddingBottom: insets.bottom + 32, paddingHorizontal: 16, gap: 24 }}
      >
        <Text variant="footnote" tone="tertiary" style={{ paddingHorizontal: 6 }}>
          {tr('routine.description')}
        </Text>
        <Card title={tr('routine.name')}>
          <View style={styles.pad}>
            <TextInput
              value={draft.name}
              onChangeText={(name) => patch({ name })}
              placeholder={tr('routine.namePlaceholder')}
              placeholderTextColor={t.textTertiary}
              maxLength={200}
              editable={!busy}
              style={inputStyle}
            />
          </View>
        </Card>
        <Card title={tr('routine.prompt')}>
          <View style={styles.pad}>
            <TextInput
              value={draft.prompt}
              onChangeText={(prompt) => patch({ prompt })}
              placeholder={tr('routine.promptPlaceholder')}
              placeholderTextColor={t.textTertiary}
              multiline
              editable={!busy}
              style={[inputStyle, styles.multiline]}
            />
          </View>
        </Card>
        <Card title={tr('routine.kind')}>
          <Options<RoutineKind>
            value={draft.kind}
            busy={busy}
            onChange={(kind) => patch({ kind })}
            options={[
              { value: 'weekly', label: tr('routine.kind.weekly') },
              { value: 'every', label: tr('routine.kind.every') },
              { value: 'once', label: tr('routine.kind.once') },
            ]}
          />
        </Card>

        {draft.kind === 'weekly' ? (
          <>
            <Card title={tr('routine.days')}>
              <View style={styles.chips}>
                {WEEKDAYS.map((day) => {
                  const on = draft.days.includes(day);
                  return (
                    <Pressable
                      key={day}
                      disabled={busy}
                      onPress={() => patch({ days: toggleWeekday(draft.days, day) })}
                      style={[
                        styles.dayChip,
                        { borderColor: on ? t.accentBlue : t.border, backgroundColor: on ? t.accentBlue : 'transparent' },
                      ]}
                    >
                      <Text variant="subhead" weight="semibold" style={{ color: on ? '#fff' : t.text }}>
                        {tr(DAY_KEYS[day] ?? 'routine.day.0')}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </Card>
            <Card title={tr('routine.times')} footer={tr('routine.timezone', { tz: draft.tz })}>
              <View style={styles.pad}>
                <View style={styles.timeList}>
                  {draft.times.map((time, index) => (
                    <Pressable
                      key={`${time}-${index}`}
                      disabled={busy}
                      onPress={() => patch({ times: draft.times.filter((_, i) => i !== index) })}
                      style={[styles.timeChip, { backgroundColor: t.elevatedHover, borderColor: t.border }]}
                    >
                      <Text variant="subhead" weight="medium">
                        {time}
                      </Text>
                      <Text variant="footnote" tone="tertiary">
                        ×
                      </Text>
                    </Pressable>
                  ))}
                </View>
                <View style={styles.timeRow}>
                  <TextInput
                    value={timeInput}
                    onChangeText={setTimeInput}
                    placeholder={tr('routine.timePlaceholder')}
                    placeholderTextColor={t.textTertiary}
                    editable={!busy}
                    style={[inputStyle, { flex: 1 }]}
                  />
                  <Pressable
                    disabled={busy}
                    onPress={addTime}
                    style={({ pressed }) => [styles.addTime, { backgroundColor: t.cardInset }, pressed && { opacity: 0.7 }]}
                  >
                    <Text variant="callout" weight="semibold" style={{ color: t.accentBlue }}>
                      {tr('routine.addTime')}
                    </Text>
                  </Pressable>
                </View>
              </View>
            </Card>
          </>
        ) : null}

        {draft.kind === 'every' ? (
          <Card title={tr('routine.interval')}>
            <View style={styles.pad}>
              <TextInput
                value={draft.intervalAmount}
                onChangeText={(intervalAmount) => patch({ intervalAmount })}
                placeholder={tr('routine.intervalPlaceholder')}
                placeholderTextColor={t.textTertiary}
                keyboardType="number-pad"
                editable={!busy}
                style={inputStyle}
              />
            </View>
            <Options<IntervalUnit>
              value={draft.intervalUnit}
              busy={busy}
              onChange={(intervalUnit) => patch({ intervalUnit })}
              options={[
                { value: 'minutes', label: tr('routine.unit.minutes') },
                { value: 'hours', label: tr('routine.unit.hours') },
              ]}
            />
          </Card>
        ) : null}

        {draft.kind === 'once' ? (
          <Card title={tr('routine.onceAt')} footer={tr('routine.onceAtHint')}>
            <View style={styles.pad}>
              <TextInput
                value={draft.onceAt}
                onChangeText={(onceAt) => patch({ onceAt })}
                placeholder={tr('routine.onceAtPlaceholder')}
                placeholderTextColor={t.textTertiary}
                autoCapitalize="none"
                autoCorrect={false}
                editable={!busy}
                style={inputStyle}
              />
            </View>
          </Card>
        ) : null}

        {error ? (
          <Text variant="footnote" tone="danger" style={{ paddingHorizontal: 6 }}>
            {error}
          </Text>
        ) : null}
        <PrimaryButton
          label={busy ? tr('routine.creating') : tr('routine.create')}
          onPress={() => void create()}
          busy={busy}
          disabled={busy}
        />
      </ScrollView>
      <FloatingHeader title={tr('routine.title')} />
    </View>
  );
}

const styles = StyleSheet.create({
  pad: { padding: 14, gap: 10 },
  input: { minHeight: 46, borderRadius: radius.lg, paddingHorizontal: 14, paddingVertical: 10, fontSize: 17 },
  multiline: { minHeight: 108, textAlignVertical: 'top' },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, padding: 14 },
  dayChip: { minWidth: 44, height: 36, paddingHorizontal: 10, borderRadius: radius.pill, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  timeList: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  timeChip: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12, height: 34, borderRadius: radius.pill, borderWidth: StyleSheet.hairlineWidth },
  timeRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  addTime: { height: 46, paddingHorizontal: 14, borderRadius: radius.lg, alignItems: 'center', justifyContent: 'center' },
});
