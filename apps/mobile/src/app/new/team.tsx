import { useMemo, useState } from 'react';
import { ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { FloatingHeader, useHeaderSpace } from '../../components/FloatingHeader';
import { BotRow, Field, PrimaryButton } from '../../components/FormUI';
import { Card, Options } from '../../components/SettingsUI';
import { Text } from '../../components/Text';
import { useTheme } from '../../components/theme';
import { useT } from '../../i18n';
import { openFresh } from '../../lib/nav';
import { createTeam, TEAM_MAX, TEAM_MIN, useClassify } from '../../lib/store';

export default function NewTeam() {
  const t = useTheme();
  const { t: tr } = useT();
  const insets = useSafeAreaInsets();
  const top = useHeaderSpace();
  const bots = useClassify((s) => s.bots);
  const [name, setName] = useState('');
  const [members, setMembers] = useState<readonly string[]>([]);
  const [chosenLead, setChosenLead] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const list = useMemo(() => Object.values(bots).sort((a, b) => Number(b.orchestrator) - Number(a.orchestrator) || a.name.localeCompare(b.name)), [bots]);
  const lead =
    chosenLead && members.includes(chosenLead)
      ? chosenLead
      : (members.find((id) => bots[id]?.orchestrator) ?? members[0] ?? null);
  const full = members.length >= TEAM_MAX;
  const ready = name.trim().length > 0 && members.length >= TEAM_MIN && members.length <= TEAM_MAX && !!lead;

  const toggle = (id: string) =>
    setMembers((now) => (now.includes(id) ? now.filter((m) => m !== id) : now.length >= TEAM_MAX ? now : [...now, id]));

  const create = async () => {
    if (!ready || !lead) return;
    setBusy(true);
    setError(null);
    try {
      const id = await createTeam({ title: name.trim(), coordinator: lead, members });
      openFresh(id);
    } catch (e) {
      setError(tr('new.failed', { message: e instanceof Error ? e.message : String(e) }));
      setBusy(false);
    }
  };

  return (
    <View style={{ flex: 1, backgroundColor: t.pane }}>
      <ScrollView
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        automaticallyAdjustKeyboardInsets
        contentContainerStyle={{ paddingTop: top, paddingBottom: insets.bottom + 32, paddingHorizontal: 16, gap: 24 }}
      >
        <Card title={tr('new.teamName')}>
          <Field value={name} onChange={setName} placeholder={tr('new.teamNamePlaceholder')} />
        </Card>
        <Card title={tr('new.members')} footer={tr('new.membersNote', { min: TEAM_MIN, max: TEAM_MAX })}>
          {list.map((bot) => {
            const on = members.includes(bot.id);
            return <BotRow key={bot.id} bot={bot} detail={bot.appearance.role} selected={on} disabled={!on && full} onPress={() => toggle(bot.id)} />;
          })}
        </Card>
        {members.length > 1 && (
          <Card title={tr('new.coordinator')} footer={tr('new.coordinatorNote')}>
            <Options
              value={lead}
              options={members.map((id) => ({ value: id, label: bots[id]?.name ?? id }))}
              onChange={setChosenLead}
            />
          </Card>
        )}
        {error ? (
          <Text variant="footnote" tone="danger" style={{ paddingHorizontal: 6 }}>
            {error}
          </Text>
        ) : null}
        <PrimaryButton label={busy ? tr('new.creating') : tr('new.create')} onPress={() => void create()} disabled={!ready} busy={busy} />
      </ScrollView>
      <FloatingHeader title={tr('new.teamTitle')} />
    </View>
  );
}
