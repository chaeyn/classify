import { Platform, useColorScheme } from 'react-native';

const dark = {
  pane: '#131313',
  sidebar: '#131313',
  elevated: '#1f1f1f',
  elevatedHover: '#2a2a2a',
  grouped: '#1c1c1c',
  hover: 'rgba(245,245,245,0.06)',
  active: 'rgba(245,245,245,0.10)',
  primary: '#f5f5f5',
  onPrimary: '#000000',
  text: '#f5f5f5',
  textSecondary: 'rgba(245,245,245,0.66)',
  textTertiary: 'rgba(245,245,245,0.46)',
  textQuaternary: 'rgba(245,245,245,0.30)',
  border: 'rgba(245,245,245,0.09)',
  borderStrong: 'rgba(245,245,245,0.18)',
  danger: '#ff6463',
  success: '#00ba69',
  warn: '#e28600',
  accentBlue: '#1884fc',
  userBubble: '#2a2a2a',
  card: '#1b1b1b',
  cardInset: '#262626',
  composer: '#1f1f1f',
  code: '#ffb08a',
};

const light: typeof dark = {
  pane: '#ffffff',
  sidebar: '#ffffff',
  elevated: '#f4f4f5',
  elevatedHover: '#ebebec',
  grouped: '#f2f2f7',
  hover: 'rgba(28,28,28,0.05)',
  active: 'rgba(28,28,28,0.08)',
  primary: '#111111',
  onPrimary: '#ffffff',
  text: '#111111',
  textSecondary: 'rgba(17,17,17,0.66)',
  textTertiary: 'rgba(17,17,17,0.48)',
  textQuaternary: 'rgba(17,17,17,0.32)',
  border: 'rgba(17,17,17,0.09)',
  borderStrong: 'rgba(17,17,17,0.18)',
  danger: '#cd2834',
  success: '#00854a',
  warn: '#aa6300',
  accentBlue: '#116dd2',
  userBubble: '#f0f0f1',
  card: '#ffffff',
  cardInset: '#f4f4f5',
  composer: '#f4f4f5',
  code: '#c2410c',
};

export type Theme = typeof dark;

export function useTheme(): Theme {
  return useColorScheme() === 'light' ? light : dark;
}

export const font = {
  mono: Platform.select({ ios: 'Menlo', android: 'monospace', default: 'ui-monospace, Menlo, monospace' }),
};

export const weights = { regular: '400', medium: '500', semibold: '600', bold: '700' } as const;

export const type = {
  caption: { fontSize: 12, lineHeight: 16 },
  footnote: { fontSize: 13, lineHeight: 18 },
  subhead: { fontSize: 15, lineHeight: 20 },
  callout: { fontSize: 16, lineHeight: 21 },
  body: { fontSize: 16, lineHeight: 23 },
  reading: { fontSize: 16, lineHeight: 25 },
  headline: { fontSize: 17, lineHeight: 22 },
  title3: { fontSize: 20, lineHeight: 25 },
  title2: { fontSize: 22, lineHeight: 28 },
  largeTitle: { fontSize: 34, lineHeight: 41, letterSpacing: 0.37 },
};

export const radius = { sm: 6, md: 10, lg: 12, card: 16, xl: 20, bubble: 22, composer: 26, pill: 9999 };
