import type { ReactNode } from 'react';
import { RefreshControl, ScrollView } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useHeaderSpace } from './FloatingHeader';
import { useTheme } from './theme';

export function SettingsPage({
  children,
  onRefresh,
  refreshing = false,
}: {
  children: ReactNode;
  onRefresh?: () => void;
  refreshing?: boolean;
}) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const top = useHeaderSpace();
  return (
    <ScrollView
      contentContainerStyle={{ paddingTop: top, paddingBottom: insets.bottom + 32, paddingHorizontal: 16, gap: 24 }}
      keyboardShouldPersistTaps="handled"
      refreshControl={
        onRefresh ? (
          <RefreshControl
            refreshing={refreshing}
            onRefresh={onRefresh}
            tintColor={t.textTertiary}
            progressViewOffset={top}
          />
        ) : undefined
      }
    >
      {children}
    </ScrollView>
  );
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
