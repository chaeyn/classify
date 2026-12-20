import { Platform, Text as RNText, type TextProps } from 'react-native';
import { font, type as scale, useTheme, weights, type Theme } from './theme';

export const WEB_SANS = '-apple-system, BlinkMacSystemFont, "Apple SD Gothic Neo", system-ui, sans-serif';

export type Variant = keyof typeof scale;
export type Tone = 'primary' | 'secondary' | 'tertiary' | 'quaternary' | 'danger' | 'success' | 'onPrimary';
export type Weight = keyof typeof weights | 'mono';

export const TONES: Record<Tone, keyof Theme> = {
  primary: 'text',
  secondary: 'textSecondary',
  tertiary: 'textTertiary',
  quaternary: 'textQuaternary',
  danger: 'danger',
  success: 'success',
  onPrimary: 'onPrimary',
};

export function Text({
  variant = 'body',
  tone = 'primary',
  weight = 'regular',
  style,
  ...rest
}: TextProps & { variant?: Variant; tone?: Tone; weight?: Weight }) {
  const t = useTheme();
  const face =
    weight === 'mono'
      ? { fontFamily: font.mono }
      : { fontWeight: weights[weight], ...(Platform.OS === 'web' && { fontFamily: WEB_SANS }) };
  return <RNText {...rest} style={[scale[variant], { color: t[TONES[tone]] }, face, style]} />;
}
