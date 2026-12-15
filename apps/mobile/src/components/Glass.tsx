import { requireOptionalNativeModule } from 'expo';
import { BlurView } from 'expo-blur';
import type { ComponentType } from 'react';
import { Platform, StyleSheet, useColorScheme, View, type StyleProp, type ViewProps, type ViewStyle } from 'react-native';
import { useTheme } from './theme';

type GlassProps = ViewProps & { interactive?: boolean; tintColor?: string };

const native = Platform.OS === 'ios' ? requireOptionalNativeModule<{ isLiquidGlassAvailable?: boolean; isGlassEffectAPIAvailable?: boolean }>('ExpoGlassEffect') : null;
const NativeGlass: ComponentType<ViewProps & { glassEffectStyle?: 'regular' | 'clear'; isInteractive?: boolean; tintColor?: string }> | null =
  native?.isLiquidGlassAvailable && native.isGlassEffectAPIAvailable
    ? // eslint-disable-next-line @typescript-eslint/no-require-imports
      (require('expo-glass-effect') as typeof import('expo-glass-effect')).GlassView
    : null;

export const HAS_LIQUID_GLASS = NativeGlass !== null;

export function Glass({ style, children, interactive, tintColor, ...rest }: GlassProps) {
  const t = useTheme();
  const scheme = useColorScheme();
  if (NativeGlass) {
    return (
      <NativeGlass glassEffectStyle="regular" isInteractive={interactive} tintColor={tintColor} style={[styles.clip, style]} {...rest}>
        {children}
      </NativeGlass>
    );
  }
  const fallback: StyleProp<ViewStyle> = [styles.clip, { borderColor: t.border, borderWidth: StyleSheet.hairlineWidth }, style];
  if (Platform.OS === 'android') {
    return (
      <View style={[fallback, { backgroundColor: t.composer }]} {...rest}>
        {children}
      </View>
    );
  }
  return (
    <BlurView
      intensity={60}
      tint={scheme === 'light' ? 'systemChromeMaterialLight' : 'systemChromeMaterialDark'}
      style={[fallback, { backgroundColor: scheme === 'light' ? 'rgba(255,255,255,0.55)' : 'rgba(30,30,30,0.55)' }]}
      {...rest}
    >
      {children}
    </BlurView>
  );
}

const styles = StyleSheet.create({
  clip: { overflow: 'hidden' },
});
