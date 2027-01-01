import type { ReactNode } from 'react';
import { ScrollView } from 'react-native';
import { PullToRefresh } from './Loading';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useHeaderSpace } from './FloatingHeader';

export function SettingsPage({
  children,
  onRefresh,
  refreshing = false,
}: {
  children: ReactNode;
  onRefresh?: () => void;
  refreshing?: boolean;
}) {
  const insets = useSafeAreaInsets();
  const top = useHeaderSpace();
  return (
    <ScrollView
      contentContainerStyle={{ paddingTop: top, paddingBottom: insets.bottom + 32, paddingHorizontal: 16, gap: 24 }}
      keyboardShouldPersistTaps="handled"
      refreshControl={
        onRefresh ? (
          <PullToRefresh
            refreshing={refreshing}
            onRefresh={onRefresh}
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
