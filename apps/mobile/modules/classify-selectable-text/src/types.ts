import type { StyleProp, ViewStyle } from 'react-native';

export type SelectableRun = {
  text: string;
  bold?: boolean;
  italic?: boolean;
  strikethrough?: boolean;
  monospace?: boolean;
  color?: string;
  fontSize?: number;
  lineHeight?: number;
  link?: string;
};

export type SelectableFontWeight = '400' | '500' | '600' | '700';
export type SelectableTextAlign = 'left' | 'center' | 'right';

export type ClassifySelectableTextProps = {
  runs: SelectableRun[];
  fontSize?: number;
  lineHeight?: number;
  fontWeight?: SelectableFontWeight;
  textAlign?: SelectableTextAlign;
  color?: string;
  linkColor?: string;
  selectionColor?: string;
  fontFamily?: string;
  monoFontFamily?: string;
  style?: StyleProp<ViewStyle>;
  onLinkPress?: (url: string) => void;
};

export type SelectableContentInset = {
  top: number;
  right: number;
  bottom: number;
  left: number;
};
