import { router } from 'expo-router';
import { Bot as BotIcon, Users } from 'lucide-react-native';
import { useMemo, useState } from 'react';
import { ScrollView, View } from 'react-native';
import { LoadingLabel } from '../../components/Loading';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ActionSheet, type Sheet } from '../../components/ActionSheet';
import { FloatingHeader, useHeaderSpace } from '../../components/FloatingHeader';
import { BotRow } from '../../components/FormUI';
import { Card, Row } from '../../components/SettingsUI';
import { useTheme } from '../../components/theme';
import { useT } from '../../i18n';
import { openQuickChat, useClassify } from '../../lib/store';

export default function NewChat() {
  const t = useTheme();
  const { t: tr } = useT();
  const insets = useSafeAreaInsets();
  const top = useHeaderSpace();
  const bots = useClassify((s) => s.bots);
  const pins = useClassify((s) => s.pins);
  const [opening, setOpening] = useState<string | null>(null);
  const [sheet, setSheet] = useState<Sheet | null>(null);

  const list = useMemo(() => {
    const rank = (id: string) => {
      const i = pins.indexOf(id);
      return i < 0 ? pins.length : i;
    };
    return Object.values(bots).sort((a, b) => rank(a.id) - rank(b.id) || a.name.localeCompare(b.name));
  }, [bots, pins]);

  const quick = async (bot: string) => {
    setOpening(bot);
    try {
      const id = await openQuickChat(bot);
      router.replace({ pathname: '/chat/[id]', params: { id } });
    } catch (e) {
      setSheet({ title: tr('home.newFailed'), message: e instanceof Error ? e.message : String(e), actions: [] });
    } finally {
      setOpening(null);
    }
  };

  return (
    <View style={{ flex: 1, backgroundColor: t.pane }}>
      <ScrollView contentContainerStyle={{ paddingTop: top, paddingBottom: insets.bottom + 32, paddingHorizontal: 16, gap: 24 }}>
        <Card>
          <Row icon={Users} tint="#5e8bff" label={tr('home.newTeam')} onPress={() => router.push('/new/team')} />
          <Row icon={BotIcon} tint="#34c759" label={tr('home.newBot')} onPress={() => router.push('/new/bot')} />
        </Card>
        {list.length > 0 && (
          <Card title={tr('home.newQuick')} footer={tr('home.newQuickDetail')}>
            {list.map((bot) => (
              <BotRow
                key={bot.id}
                bot={bot}
                detail={bot.appearance.role}
                disabled={opening !== null}
                onPress={() => void quick(bot.id)}
                right={opening === bot.id ? <LoadingLabel /> : null}
              />
            ))}
          </Card>
        )}
      </ScrollView>
      <FloatingHeader title={tr('home.new')} />
      <ActionSheet sheet={sheet} onClose={() => setSheet(null)} />
    </View>
  );
}
