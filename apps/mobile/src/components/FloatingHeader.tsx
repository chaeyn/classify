import { router } from 'expo-router';
import { ChevronLeft } from 'lucide-react-native';
import type { ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useT } from '../i18n';
import { IconButton } from './IconButton';
import { Text } from './Text';
import { useTheme } from './theme';

export function useHeaderSpace(): number {
  return useSafeAreaInsets().top + 6 + 44 + 18;
}

export function goBack() {
  if (router.canGoBack()) router.back();
  else router.replace('/');
}

export function FloatingHeader({ title, right }: { title?: string; right?: ReactNode }) {
  const t = useTheme();
  const { t: tr } = useT();
  const insets = useSafeAreaInsets();
  return (
    <>
      <View pointerEvents="none" style={[styles.shade, { height: insets.top + 56, backgroundColor: t.pane, opacity: 0.94 }]} />
      <View pointerEvents="box-none" style={[styles.bar, { top: insets.top + 6 }]}>
        <IconButton icon={ChevronLeft} label={tr('common.back')} onPress={goBack} />
        <Text variant="headline" weight="semibold" numberOfLines={1} style={styles.title}>
          {title}
        </Text>
        <View style={styles.side}>{right}</View>
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  shade: { position: 'absolute', left: 0, right: 0, top: 0 },
  bar: { position: 'absolute', left: 12, right: 12, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  title: { flex: 1, textAlign: 'center' },
  side: { width: 44, alignItems: 'flex-end' },
});
