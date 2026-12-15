import * as Haptics from 'expo-haptics';
import type { LucideIcon } from 'lucide-react-native';
import { useEffect, useState, type ReactNode } from 'react';
import { Animated, PanResponder, Platform, Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';
import { Text } from './Text';

export type SwipeAction = { label: string; icon: LucideIcon; color: string; onPress: () => void };

const OPEN = 84;

const open: { close: (() => void) | null } = { close: null };

function buzz() {
  if (Platform.OS !== 'web') void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
}

class Swiper {
  readonly x = new Animated.Value(0);
  private offset = 0;
  private armed = false;
  private left?: SwipeAction;
  private right?: SwipeAction;
  private full = 200;

  configure(left: SwipeAction | undefined, right: SwipeAction | undefined, full: number) {
    this.left = left;
    this.right = right;
    this.full = full;
  }

  settle = (to: number) => {
    this.offset = to;
    Animated.spring(this.x, { toValue: to, useNativeDriver: true, bounciness: 0, speed: 18 }).start();
    if (to !== 0) {
      if (open.close && open.close !== this.close) open.close();
      open.close = this.close;
    } else if (open.close === this.close) open.close = null;
  };

  close = () => this.settle(0);

  run = (action: SwipeAction) => {
    this.settle(0);
    action.onPress();
  };

  private clamp(dx: number) {
    const v = this.offset + dx;
    if (v > 0 && !this.left) return 0;
    if (v < 0 && !this.right) return 0;
    return v;
  }

  readonly responder = PanResponder.create({
    onMoveShouldSetPanResponder: (_, g) => Math.abs(g.dx) > 12 && Math.abs(g.dx) > Math.abs(g.dy) * 1.6,
    onPanResponderTerminationRequest: () => false,
    onPanResponderGrant: () => {
      if (open.close && open.close !== this.close) open.close();
      this.armed = false;
    },
    onPanResponderMove: (_, g) => {
      const v = this.clamp(g.dx);
      this.x.setValue(v);
      const past = Math.abs(v) > this.full;
      if (past !== this.armed) {
        this.armed = past;
        buzz();
      }
    },
    onPanResponderRelease: (_, g) => {
      const v = this.clamp(g.dx);
      if (Math.abs(v) > this.full) {
        const action = v > 0 ? this.left : this.right;
        if (action) this.run(action);
      } else if (Math.abs(v) > OPEN / 2) this.settle(v > 0 ? OPEN : -OPEN);
      else this.settle(0);
    },
    onPanResponderTerminate: () => this.settle(0),
  });
}

export function SwipeRow({ left, right, children }: { left?: SwipeAction; right?: SwipeAction; children: ReactNode }) {
  const { width } = useWindowDimensions();
  const [swiper] = useState(() => new Swiper());
  useEffect(() => swiper.configure(left, right, width * 0.45), [swiper, left, right, width]);
  const { x } = swiper;
  const run = swiper.run;

  return (
    <View style={styles.clip}>
      {left && (
        <Animated.View style={[styles.under, { backgroundColor: left.color, opacity: x.interpolate({ inputRange: [0, 1, OPEN], outputRange: [0, 1, 1], extrapolate: 'clamp' }) }]}>
          <Pressable onPress={() => run(left)} style={[styles.button, { left: 0 }]} accessibilityLabel={left.label}>
            <left.icon size={22} color="#fff" strokeWidth={2} />
            <Text variant="caption" weight="semibold" style={{ color: '#fff' }}>
              {left.label}
            </Text>
          </Pressable>
        </Animated.View>
      )}
      {right && (
        <Animated.View style={[styles.under, { backgroundColor: right.color, opacity: x.interpolate({ inputRange: [-OPEN, -1, 0], outputRange: [1, 1, 0], extrapolate: 'clamp' }) }]}>
          <Pressable onPress={() => run(right)} style={[styles.button, { right: 0 }]} accessibilityLabel={right.label}>
            <right.icon size={22} color="#fff" strokeWidth={2} />
            <Text variant="caption" weight="semibold" style={{ color: '#fff' }}>
              {right.label}
            </Text>
          </Pressable>
        </Animated.View>
      )}
      <Animated.View {...swiper.responder.panHandlers} style={{ transform: [{ translateX: x }] }}>
        {children}
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  clip: { overflow: 'hidden' },
  under: { position: "absolute", top: 0, bottom: 0, left: 0, right: 0 },
  button: { position: 'absolute', top: 0, bottom: 0, width: OPEN, alignItems: 'center', justifyContent: 'center', gap: 4 },
});
