import { requireNativeViewManager, requireOptionalNativeModule } from 'expo-modules-core';
import { useCallback } from 'react';
import {
  Platform,
  StyleSheet,
  Text as RNText,
  View,
  type StyleProp,
  type TextStyle,
  type ViewStyle,
} from 'react-native';
import {
  extractLinkUrl,
  isSelectableTextAvailable,
  normalizeFontWeight,
  normalizeTextAlign,
  resolveContentInset,
  runStyle,
  splitSelectableStyle,
  type FlatStyle,
} from './normalize';
import type {
  ClassifySelectableTextProps,
  SelectableContentInset,
  SelectableFontWeight,
  SelectableRun,
  SelectableTextAlign,
} from './types';

export type {
  ClassifySelectableTextProps,
  SelectableFontWeight,
  SelectableRun,
  SelectableTextAlign,
} from './types';

type NativeSelectableTextProps = {
  runs: SelectableRun[];
  fontSize: number;
  lineHeight?: number;
  fontWeight: SelectableFontWeight;
  textAlign?: SelectableTextAlign;
  color?: string;
  linkColor?: string;
  selectionColor?: string;
  fontFamily?: string;
  monoFontFamily: string;
  contentInset: SelectableContentInset;
  style: StyleProp<ViewStyle>;
  onLinkPress?: (event: unknown) => void;
};

const nativeModule = Platform.OS === 'ios' ? requireOptionalNativeModule('ClassifySelectableText') : null;

export const selectableTextAvailable: boolean = isSelectableTextAvailable(Platform.OS, nativeModule);

const NativeSelectableText = selectableTextAvailable
  ? requireNativeViewManager<NativeSelectableTextProps>('ClassifySelectableText', 'ClassifySelectableTextView')
  : null;

const styles = StyleSheet.create({
  hidden: { opacity: 0 },
  native: StyleSheet.absoluteFill,
});

function flatNumber(flat: FlatStyle | undefined, key: string): number | undefined {
  const value = flat?.[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function flatString(flat: FlatStyle | undefined, key: string): string | undefined {
  const value = flat?.[key];
  return typeof value === 'string' ? value : undefined;
}

function resolveMonoFontFamily(monoFontFamily: string | undefined): string {
  return monoFontFamily ?? 'Menlo';
}

export default function ClassifySelectableText(props: ClassifySelectableTextProps) {
  if (!NativeSelectableText) {
    return <FallbackSelectableText {...props} />;
  }
  return <NativeSelectableTextHost {...props} nativeComponent={NativeSelectableText} />;
}

function NativeSelectableTextHost({
  runs,
  fontSize = 16,
  lineHeight,
  fontWeight = '400',
  textAlign,
  color,
  linkColor,
  selectionColor,
  fontFamily,
  monoFontFamily,
  style,
  onLinkPress,
  nativeComponent,
}: ClassifySelectableTextProps & { nativeComponent: NonNullable<typeof NativeSelectableText> }) {
  const flat = StyleSheet.flatten(style) as FlatStyle | undefined;
  const { box, text } = splitSelectableStyle(flat);
  const contentInset = resolveContentInset(flat);

  const resolvedFontSize = flatNumber(flat, 'fontSize') ?? fontSize;
  const resolvedLineHeight = flatNumber(flat, 'lineHeight') ?? lineHeight;
  const resolvedFontWeight =
    normalizeFontWeight(flat?.fontWeight) ?? normalizeFontWeight(fontWeight) ?? '400';
  const resolvedTextAlign = normalizeTextAlign(flat?.textAlign) ?? normalizeTextAlign(textAlign);
  const resolvedColor = flatString(flat, 'color') ?? color;
  const resolvedFontFamily = flatString(flat, 'fontFamily') ?? fontFamily;
  const resolvedMonoFontFamily = resolveMonoFontFamily(monoFontFamily);

  const hiddenTextStyle: TextStyle = {
    ...(text as TextStyle),
    fontSize: resolvedFontSize,
    ...(resolvedLineHeight !== undefined ? { lineHeight: resolvedLineHeight } : null),
    fontWeight: resolvedFontWeight,
    ...(resolvedTextAlign !== undefined ? { textAlign: resolvedTextAlign } : null),
    ...(resolvedFontFamily !== undefined ? { fontFamily: resolvedFontFamily } : null),
    ...(resolvedColor !== undefined ? { color: resolvedColor } : null),
  };

  const handleLinkPress = useCallback(
    (event: unknown) => {
      const url = extractLinkUrl(event);
      if (url) onLinkPress?.(url);
    },
    [onLinkPress],
  );

  const NativeView = nativeComponent;

  return (
    <View collapsable={false} style={box as ViewStyle}>
      <RNText
        accessibilityElementsHidden
        allowFontScaling={false}
        accessible={false}
        aria-hidden
        importantForAccessibility="no-hide-descendants"
        pointerEvents="none"
        style={[hiddenTextStyle, styles.hidden]}
      >
        {runs.length > 0
          ? runs.map((run, index) => (
              <RNText key={index} style={runStyle(run, resolvedMonoFontFamily)}>
                {run.text}
              </RNText>
            ))
          : ''}
      </RNText>
      <NativeView
        runs={runs}
        fontSize={resolvedFontSize}
        lineHeight={resolvedLineHeight}
        fontWeight={resolvedFontWeight}
        textAlign={resolvedTextAlign}
        color={resolvedColor}
        linkColor={linkColor}
        selectionColor={selectionColor}
        fontFamily={resolvedFontFamily}
        monoFontFamily={resolvedMonoFontFamily}
        contentInset={contentInset}
        style={styles.native}
        onLinkPress={onLinkPress ? handleLinkPress : undefined}
      />
    </View>
  );
}

function FallbackSelectableText({
  runs,
  fontSize = 16,
  lineHeight,
  fontWeight = '400',
  textAlign,
  color,
  fontFamily,
  monoFontFamily,
  style,
  onLinkPress,
}: ClassifySelectableTextProps) {
  const resolvedMonoFontFamily = resolveMonoFontFamily(monoFontFamily);
  const baseStyle: TextStyle = {
    fontSize,
    ...(lineHeight !== undefined ? { lineHeight } : null),
    fontWeight,
    ...(textAlign !== undefined ? { textAlign } : null),
    ...(color !== undefined ? { color } : null),
    ...(fontFamily !== undefined ? { fontFamily } : null),
  };
  return (
    <RNText selectable style={[baseStyle, style as unknown as StyleProp<TextStyle>]}>
      {runs.map((run, index) => {
        const link = run.link;
        return (
          <RNText
            key={index}
            style={runStyle(run, resolvedMonoFontFamily)}
            onPress={link && onLinkPress ? () => onLinkPress(link) : undefined}
            suppressHighlighting={link && onLinkPress ? true : undefined}
          >
            {run.text}
          </RNText>
        );
      })}
    </RNText>
  );
}
