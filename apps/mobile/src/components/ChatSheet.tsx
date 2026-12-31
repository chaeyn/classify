import { X } from 'lucide-react-native';
import type { ReactNode } from 'react';
import { KeyboardAvoidingView, Modal, Platform, Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useT } from '../i18n';
import { Text } from './Text';
import { radius, useTheme } from './theme';

export function ChatSheet({ visible, title, hint, onClose, onShow, children }: {
  visible: boolean;
  title: string;
  hint?: string;
  onClose: () => void;
  onShow?: () => void;
  children: ReactNode;
}) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const { t: tr } = useT();
  return (
    <Modal visible={visible} transparent animationType="fade" onShow={onShow} onRequestClose={onClose} statusBarTranslucent>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.keyboard}>
        <Pressable style={[StyleSheet.absoluteFill, styles.scrim]} onPress={onClose} accessibilityLabel={tr('common.close')} />
        <View pointerEvents="box-none" style={[styles.wrap, {
          paddingTop: insets.top + 12,
          paddingBottom: Math.max(insets.bottom, 12),
          paddingLeft: insets.left + 12,
          paddingRight: insets.right + 12,
        }]}>
          <View style={[styles.card, { backgroundColor: t.elevated, borderColor: t.border }]}>
            <View style={[styles.head, { borderBottomColor: t.border }]}>
              <View style={{ flex: 1, gap: 2 }}>
                <Text variant="headline" weight="semibold" accessibilityRole="header">{title}</Text>
                {hint ? <Text variant="footnote" tone="secondary">{hint}</Text> : null}
              </View>
              <Pressable onPress={onClose} hitSlop={10} accessibilityRole="button" accessibilityLabel={tr('common.close')} style={({ pressed }) => [styles.close, pressed && { opacity: 0.6 }]}>
                <X size={20} color={t.textSecondary} />
              </Pressable>
            </View>
            {children}
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  keyboard: { flex: 1, justifyContent: 'flex-end' },
  scrim: { backgroundColor: 'rgba(0,0,0,0.45)' },
  wrap: { flexShrink: 1 },
  card: { flexShrink: 1, borderRadius: radius.card + 8, borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden' },
  head: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingLeft: 16,
    paddingRight: 10,
    paddingVertical: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  close: { width: 32, height: 32, alignItems: 'center', justifyContent: 'center' },
});
