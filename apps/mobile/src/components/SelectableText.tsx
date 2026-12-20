import { Platform, Text as RNText, View, type StyleProp, type TextStyle, type ViewStyle } from 'react-native';
import { TONES, WEB_SANS, type Tone, type Variant, type Weight } from './Text';
import { MaruSelectableText, selectableTextAvailable } from './selectableTextNative';
import type { SelectableRun, SelectableTextAlign } from './selectableTextContract';
import { font, type as scale, useTheme, weights } from './theme';

type Props = {
  variant?: Variant;
  tone?: Tone;
  weight?: Weight;
  textAlign?: SelectableTextAlign;
  style?: StyleProp<TextStyle>;
  containerStyle?: StyleProp<ViewStyle>;
  onLinkPress?: (url: string) => void;
} & ({ runs: SelectableRun[]; text?: never } | { text: string; runs?: never });

export function SelectableText({
  variant = 'body',
  tone = 'primary',
  weight = 'regular',
  textAlign,
  style,
  containerStyle,
  onLinkPress,
  ...content
}: Props) {
  const t = useTheme();
  const runs: SelectableRun[] = content.runs ?? [{ text: content.text }];
  const color = t[TONES[tone]];
  if (selectableTextAvailable && MaruSelectableText) {
    return (
      <MaruSelectableText
        runs={runs}
        fontSize={scale[variant].fontSize}
        lineHeight={scale[variant].lineHeight}
        fontWeight={weight === 'mono' ? '400' : weights[weight]}
        textAlign={textAlign}
        color={color}
        linkColor={t.accentBlue}
        selectionColor={t.accentBlue}
        fontFamily={weight === 'mono' ? font.mono : Platform.OS === 'web' ? WEB_SANS : undefined}
        monoFontFamily={font.mono}
        style={containerStyle}
        onLinkPress={onLinkPress}
      />
    );
  }
  const face =
    weight === 'mono'
      ? { fontFamily: font.mono }
      : { fontWeight: weights[weight], ...(Platform.OS === 'web' && { fontFamily: WEB_SANS }) };
  const body = (
    <RNText selectable style={[scale[variant], { color }, face, textAlign ? { textAlign } : null, style]}>
      {runs.map((run, i) => {
        const link = run.link;
        const open = link && onLinkPress ? () => onLinkPress(link) : undefined;
        return (
          <RNText key={i} style={runStyle(run)} onPress={open} suppressHighlighting={open ? true : undefined}>
            {run.text}
          </RNText>
        );
      })}
    </RNText>
  );
  return containerStyle ? <View style={containerStyle}>{body}</View> : body;
}

function runStyle(run: SelectableRun): TextStyle {
  return {
    fontWeight: run.bold ? '700' : undefined,
    fontStyle: run.italic ? 'italic' : undefined,
    textDecorationLine: run.strikethrough ? 'line-through' : undefined,
    fontFamily: run.monospace ? font.mono : undefined,
    color: run.color,
    fontSize: run.fontSize,
    lineHeight: run.lineHeight,
  };
}
