import type { LucideIcon } from 'lucide-react-native';
import { Pressable, StyleSheet, View } from 'react-native';
import { Glass } from './Glass';
import { Text } from './Text';
import { useTheme } from './theme';

export function IconButton({ icon: Icon, onPress, badge, label, size = 44 }: { icon: LucideIcon; onPress: () => void; badge?: number; label: string; size?: number }) {
  const t = useTheme();
  return (
    <Pressable onPress={onPress} accessibilityLabel={label} hitSlop={4} style={({ pressed }) => ({ opacity: pressed ? 0.75 : 1 })}>
      <Glass interactive style={[styles.button, { width: size, height: size, borderRadius: size / 2 }]}>
        <Icon size={20} color={t.text} strokeWidth={1.9} />
      </Glass>
      {badge ? (
        <View style={[styles.badge, { backgroundColor: t.danger, borderColor: t.pane }]}>
          <Text variant="caption" weight="semibold" style={{ color: '#fff', fontSize: 11, lineHeight: 14 }}>
            {badge}
          </Text>
        </View>
      ) : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: { alignItems: 'center', justifyContent: 'center' },
  badge: { position: 'absolute', top: -2, right: -2, minWidth: 18, height: 18, borderRadius: 9, borderWidth: 2, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 4 },
});
