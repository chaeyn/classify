import { useLocalSearchParams } from 'expo-router';
import { ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { FloatingHeader, useHeaderSpace } from '../../components/FloatingHeader';
import { Markdown } from '../../components/Markdown';
import { SelectableText } from '../../components/SelectableText';
import { LoadState } from '../../components/SettingsUI';
import { useTheme } from '../../components/theme';
import { useT } from '../../i18n';
import { useServer } from '../../lib/server';
import { shortTime } from '../../lib/time';

export default function BotFile() {
  const t = useTheme();
  const { t: tr } = useT();
  const insets = useSafeAreaInsets();
  const top = useHeaderSpace();
  const { id, path } = useLocalSearchParams<{ id: string; path: string }>();
  const file = useServer('bot.files.read', { bot: id, path });
  const name = path?.split('/').pop() ?? path;
  const markdown = /\.(md|markdown)$/i.test(path ?? '');
  return (
    <View style={{ flex: 1, backgroundColor: t.pane }}>
      <ScrollView contentContainerStyle={{ paddingTop: top, paddingBottom: insets.bottom + 32, paddingHorizontal: 18, gap: 12 }}>
        <SelectableText
          variant="footnote"
          tone="tertiary"
          weight="mono"
          text={`${path ?? ''}${file.data ? ` · ${shortTime(file.data.modifiedAt)}` : ''}`}
        />
        {file.data ? (
          markdown ? (
            <Markdown text={file.data.text} />
          ) : (
            <SelectableText variant="footnote" weight="mono" text={file.data.text} />
          )
        ) : null}
        <LoadState loading={file.loading && !file.data} error={file.error} onRetry={file.reload} retryLabel={tr('common.retry')} />
      </ScrollView>
      <FloatingHeader title={name} />
    </View>
  );
}
