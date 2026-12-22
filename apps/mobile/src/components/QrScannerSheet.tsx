import { PermissionStatus } from 'expo';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { useT } from '../i18n';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, AppState, Linking, Modal, Platform, Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { createScanGate } from '../lib/pairLink';
import { Text } from './Text';
import { radius } from './theme';

export function QrScannerSheet({ onClose, onScan }: { onClose: () => void; onScan: (payload: string) => boolean }) {
  const insets = useSafeAreaInsets();
  const { t: tr } = useT();
  const [permission, requestPermission, getPermission] = useCameraPermissions();
  const [available, setAvailable] = useState<boolean | null>(Platform.OS !== 'web');
  const [done, setDone] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const asked = useRef(false);
  const settled = useRef(false);
  const gate = useRef(createScanGate()).current;

  useEffect(() => {
    if (Platform.OS !== 'web') return;
    let alive = true;
    void CameraView.isAvailableAsync()
      .then((ok) => {
        if (alive) setAvailable(ok === true);
      })
      .catch(() => {
        if (alive) setAvailable(true);
      });
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    if (available !== true || !permission || permission.granted || asked.current) return;
    if (permission.status !== PermissionStatus.UNDETERMINED) return;
    asked.current = true;
    void requestPermission();
  }, [available, permission, requestPermission]);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (next) => {
      if (next === 'active') void getPermission();
    });
    return () => subscription.remove();
  }, [getPermission]);

  const handleBarcode = ({ data }: { data: string }) => {
    if (settled.current) return;
    if (!gate.accept(data)) return;
    if (onScan(data)) {
      settled.current = true;
      setDone(true);
      onClose();
      return;
    }
    setNote(tr('pair.scan.notPairing'));
  };

  const starting = (
    <View style={styles.center}>
      <ActivityIndicator color="#ffffff" />
      <Text variant="subhead" style={styles.muted}>
        {tr('pair.scan.starting')}
      </Text>
    </View>
  );

  let content = starting;
  if (available === false) {
    content = (
      <View style={styles.center}>
        <Text variant="subhead" style={styles.hint}>
          {tr('pair.scan.cameraUnavailable')}
        </Text>
      </View>
    );
  } else if (available === true && permission && permission.status !== PermissionStatus.UNDETERMINED) {
    if (!permission.granted) {
      content = (
        <View style={styles.center}>
          <Text variant="title3" weight="semibold" style={styles.title}>
            {tr('pair.scan.cameraDeniedTitle')}
          </Text>
          <Text variant="subhead" style={styles.muted}>
            {tr('pair.scan.cameraDeniedBody')}
          </Text>
          <Pressable
            accessibilityRole="button"
            onPress={() => void Linking.openSettings().catch(() => {})}
            style={({ pressed }) => [styles.settingsButton, { opacity: pressed ? 0.75 : 1 }]}
          >
            <Text variant="callout" weight="semibold" style={{ color: '#000000' }}>
              {tr('notifications.openSettings')}
            </Text>
          </Pressable>
        </View>
      );
    } else {
      content = (
        <View style={styles.cameraArea}>
          <CameraView
            style={StyleSheet.absoluteFill}
            facing="back"
            active
            barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
            onBarcodeScanned={done ? undefined : handleBarcode}
            onMountError={() => setAvailable(false)}
          />
          <View pointerEvents="none" style={styles.overlay}>
            <View style={styles.frame} />
            <Text variant="subhead" style={styles.hint}>
              {tr('pair.scan.hint')}
            </Text>
            {note ? (
              <View style={styles.notePill}>
                <Text variant="subhead" weight="semibold" style={styles.title}>
                  {note}
                </Text>
              </View>
            ) : null}
          </View>
        </View>
      );
    }
  }

  return (
    <Modal visible animationType="slide" onRequestClose={onClose} statusBarTranslucent>
      <View style={[styles.root, { paddingTop: insets.top + 12, paddingBottom: insets.bottom + 16 }]}>
        <View style={styles.header}>
          <Text variant="headline" weight="semibold" style={styles.title}>
            {tr('pair.scan.title')}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={tr('common.close')}
            onPress={onClose}
            style={({ pressed }) => [styles.close, { opacity: pressed ? 0.75 : 1 }]}
          >
            <Text variant="callout" weight="semibold" style={styles.title}>
              {tr('common.close')}
            </Text>
          </Pressable>
        </View>
        <View style={styles.body}>{content}</View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#000000' },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 20, paddingVertical: 8 },
  close: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: radius.pill, backgroundColor: 'rgba(255,255,255,0.16)' },
  body: { flex: 1, justifyContent: 'center' },
  center: { alignItems: 'center', gap: 14, paddingHorizontal: 28 },
  cameraArea: { flex: 1, margin: 20, borderRadius: radius.xl, overflow: 'hidden', backgroundColor: '#111111' },
  overlay: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 20,
  },
  frame: { width: 240, height: 240, borderWidth: 3, borderColor: '#ffffff', borderRadius: radius.xl },
  title: { color: '#ffffff' },
  muted: { color: 'rgba(255,255,255,0.72)', textAlign: 'center' },
  hint: { color: '#ffffff', textAlign: 'center', paddingHorizontal: 24 },
  notePill: { backgroundColor: 'rgba(0,0,0,0.72)', paddingHorizontal: 16, paddingVertical: 10, borderRadius: radius.pill },
  settingsButton: {
    marginTop: 6,
    height: 46,
    paddingHorizontal: 22,
    borderRadius: radius.pill,
    backgroundColor: '#ffffff',
    alignItems: 'center',
    justifyContent: 'center',
  },
});
