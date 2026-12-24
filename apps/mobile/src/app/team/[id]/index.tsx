import { router, Stack, useLocalSearchParams } from 'expo-router';
import { Trash2, Waypoints } from 'lucide-react-native';
import { useMemo, useState } from 'react';
import { ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ActionSheet, type Sheet } from '../../../components/ActionSheet';
import { FloatingHeader, goBack, useHeaderSpace } from '../../../components/FloatingHeader';
import { BotRow, Field, PrimaryButton } from '../../../components/FormUI';
import { Card, Options, Row } from '../../../components/SettingsUI';
import { Text } from '../../../components/Text';
import { useTheme } from '../../../components/theme';
import { useT } from '../../../i18n';
import { deleteConversation, updateTeam, useClassify } from '../../../lib/store';
import {
  TEAM_MAX_MEMBERS,
  TEAM_MIN_MEMBERS,
  teamCoordinatorId,
  teamDraftError,
  toggleTeamMember,
} from '../../../lib/teamOps';
import { teamMemberIds } from '../../../lib/teams';
import type { Conversation } from '../../../protocol';

export default function EditTeam() {
  const t = useTheme();
  const { t: tr } = useT();
  const { id } = useLocalSearchParams<{ id: string }>();
  const top = useHeaderSpace();
  const conversation = useClassify((s) => s.conversations[id]);

  if (!conversation || conversation.kind !== 'team') {
    return (
      <View style={{ flex: 1, backgroundColor: t.pane }}>
        <Stack.Screen options={{ headerShown: false }} />
        <View style={{ paddingTop: top + 16, paddingHorizontal: 20 }}>
          <Text variant="subhead" tone="tertiary">
            {tr('team.notFound')}
          </Text>
        </View>
        <FloatingHeader title={tr('team.editTitle')} />
      </View>
    );
  }

  return (
    <View style={{ flex: 1, backgroundColor: t.pane }}>
      <Stack.Screen options={{ headerShown: false }} />
      <EditTeamForm key={conversation.id} team={conversation} />
    </View>
  );
}

function EditTeamForm({ team }: { team: Conversation }) {
  const t = useTheme();
  const { t: tr } = useT();
  const insets = useSafeAreaInsets();
  const top = useHeaderSpace();
  const bots = useClassify((s) => s.bots);
  const initialMembers = teamMemberIds(team);
  const initialCoordinator = teamCoordinatorId(team);
  const [title, setTitle] = useState(team.title ?? '');
  const [members, setMembers] = useState<string[]>(initialMembers);
  const [coordinator, setCoordinator] = useState(
    initialMembers.includes(initialCoordinator)
      ? initialCoordinator
      : (initialMembers[0] ?? ''),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sheet, setSheet] = useState<Sheet | null>(null);

  const list = useMemo(
    () =>
      Object.values(bots).sort(
        (a, b) =>
          Number(b.orchestrator) - Number(a.orchestrator) ||
          a.name.localeCompare(b.name),
      ),
    [bots],
  );
  const full = members.length >= TEAM_MAX_MEMBERS;
  const draftError = teamDraftError(title, members, coordinator);
  const coordinatorOptions = members.map((id) => ({
    value: id,
    label: bots[id]?.name ?? id,
  }));

  const toggle = (id: string) => {
    const next = toggleTeamMember(members, id, coordinator, TEAM_MAX_MEMBERS);
    setMembers(next.members);
    setCoordinator(next.coordinator);
  };

  const save = async () => {
    if (draftError !== null || busy) return;
    setBusy(true);
    setError(null);
    try {
      await updateTeam(team.id, { title, coordinator, members });
      goBack();
    } catch (e) {
      setError(
        tr('team.saveFailed', {
          message: e instanceof Error ? e.message : String(e),
        }),
      );
      setBusy(false);
    }
  };

  const confirmDelete = () =>
    setSheet({
      title: tr('home.deleteTeamTitle', {
        name: team.title ?? bots[team.bot]?.name ?? '',
      }),
      message: tr('home.deleteChatBody'),
      actions: [
        {
          label: tr('team.delete'),
          icon: Trash2,
          destructive: true,
          onPress: () =>
            void deleteConversation(team).then(
              () => {
                router.dismissAll();
                router.replace('/');
              },
              (e: unknown) =>
                setError(
                  tr('team.deleteFailed', {
                    message: e instanceof Error ? e.message : String(e),
                  }),
                ),
            ),
        },
      ],
    });

  return (
    <>
      <ScrollView
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        automaticallyAdjustKeyboardInsets
        contentContainerStyle={{
          paddingTop: top,
          paddingBottom: insets.bottom + 32,
          paddingHorizontal: 16,
          gap: 24,
        }}
      >
        <Text variant="footnote" tone="tertiary" style={{ paddingHorizontal: 6 }}>
          {tr('team.editDescription')}
        </Text>
        <Card title={tr('team.name')}>
          <Field
            value={title}
            onChange={setTitle}
            placeholder={tr('team.namePlaceholder')}
            onSubmit={() => void save()}
          />
        </Card>
        <Card
          title={tr('team.members', {
            count: members.length,
            max: TEAM_MAX_MEMBERS,
          })}
          footer={tr('team.membersHint', {
            min: TEAM_MIN_MEMBERS,
            max: TEAM_MAX_MEMBERS,
          })}
        >
          {list.map((bot) => {
            const on = members.includes(bot.id);
            return (
              <BotRow
                key={bot.id}
                bot={bot}
                detail={bot.appearance.role}
                selected={on}
                disabled={!on && full}
                onPress={() => toggle(bot.id)}
              />
            );
          })}
        </Card>
        {members.length > 1 ? (
          <Card title={tr('team.coordinator')} footer={tr('team.coordinatorNote')}>
            <Options
              value={coordinator}
              options={coordinatorOptions}
              onChange={setCoordinator}
            />
          </Card>
        ) : null}
        {error ? (
          <Text variant="footnote" tone="danger" style={{ paddingHorizontal: 6 }}>
            {error}
          </Text>
        ) : null}
        <PrimaryButton
          label={busy ? tr('team.saving') : tr('team.save')}
          onPress={() => void save()}
          disabled={draftError !== null}
          busy={busy}
        />
        <Card>
          <Row
            icon={Waypoints}
            tint={t.textTertiary}
            label={tr('team.routeLog')}
            detail={tr('team.routeLogDetail')}
            onPress={() =>
              router.push({ pathname: '/team/[id]/log', params: { id: team.id } })
            }
          />
          <Row
            icon={Trash2}
            tint={t.danger}
            label={tr('team.delete')}
            danger
            onPress={confirmDelete}
          />
        </Card>
      </ScrollView>
      <FloatingHeader title={tr('team.editTitle')} />
      <ActionSheet sheet={sheet} onClose={() => setSheet(null)} />
    </>
  );
}
