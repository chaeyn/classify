import type { TextStyle } from 'react-native';
import type {
  SelectableContentInset,
  SelectableFontWeight,
  SelectableRun,
  SelectableTextAlign,
} from './types';

export type FlatStyle = Record<string, unknown>;

export const TEXT_STYLE_KEYS = new Set([
  'color',
  'fontFamily',
  'fontFeatureSettings',
  'fontSize',
  'fontStyle',
  'fontVariant',
  'fontVariationSettings',
  'fontWeight',
  'hyphenationFrequency',
  'includeFontPadding',
  'letterSpacing',
  'lineBreakStrategyIOS',
  'lineHeight',
  'textAlign',
  'textAlignVertical',
  'textBreakStrategy',
  'textDecorationColor',
  'textDecorationLine',
  'textDecorationStyle',
  'textShadowColor',
  'textShadowOffset',
  'textShadowRadius',
  'textTransform',
  'writingDirection',
]);

function edgeValue(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, value) : undefined;
}

export function resolvePadding(flat: FlatStyle | undefined): SelectableContentInset {
  const style = flat ?? {};
  const base = edgeValue(style.padding) ?? 0;
  const inline = edgeValue(style.paddingInline) ?? base;
  const block = edgeValue(style.paddingBlock) ?? base;
  const horizontal = edgeValue(style.paddingHorizontal) ?? inline;
  const vertical = edgeValue(style.paddingVertical) ?? block;
  return {
    top: edgeValue(style.paddingTop) ?? edgeValue(style.paddingBlockStart) ?? vertical,
    right: edgeValue(style.paddingRight) ?? edgeValue(style.paddingEnd) ?? edgeValue(style.paddingInlineEnd) ?? horizontal,
    bottom: edgeValue(style.paddingBottom) ?? edgeValue(style.paddingBlockEnd) ?? vertical,
    left: edgeValue(style.paddingLeft) ?? edgeValue(style.paddingStart) ?? edgeValue(style.paddingInlineStart) ?? horizontal,
  };
}

export function resolveBorder(flat: FlatStyle | undefined): SelectableContentInset {
  const style = flat ?? {};
  const base = edgeValue(style.borderWidth) ?? 0;
  return {
    top: edgeValue(style.borderTopWidth) ?? edgeValue(style.borderBlockStartWidth) ?? base,
    right: edgeValue(style.borderRightWidth) ?? edgeValue(style.borderEndWidth) ?? base,
    bottom: edgeValue(style.borderBottomWidth) ?? edgeValue(style.borderBlockEndWidth) ?? base,
    left: edgeValue(style.borderLeftWidth) ?? edgeValue(style.borderStartWidth) ?? base,
  };
}

export function resolveContentInset(flat: FlatStyle | undefined): SelectableContentInset {
  const padding = resolvePadding(flat);
  const border = resolveBorder(flat);
  return {
    top: padding.top + border.top,
    right: padding.right + border.right,
    bottom: padding.bottom + border.bottom,
    left: padding.left + border.left,
  };
}

export function splitSelectableStyle(flat: FlatStyle | undefined): { box: FlatStyle; text: FlatStyle } {
  const box: FlatStyle = {};
  const text: FlatStyle = {};
  if (!flat) return { box, text };
  for (const [key, value] of Object.entries(flat)) {
    if (TEXT_STYLE_KEYS.has(key)) text[key] = value;
    else box[key] = value;
  }
  return { box, text };
}

export function normalizeFontWeight(value: unknown): SelectableFontWeight | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) value = String(value);
  if (typeof value !== 'string') return undefined;
  const normalized = value.trim().toLowerCase();
  if (normalized === 'normal') return '400';
  if (normalized === 'bold') return '700';
  if (normalized === '400' || normalized === '500' || normalized === '600' || normalized === '700') {
    return normalized;
  }
  const numeric = Number(normalized);
  if (!Number.isFinite(numeric)) return undefined;
  if (numeric <= 450) return '400';
  if (numeric <= 550) return '500';
  if (numeric <= 650) return '600';
  return '700';
}

export function normalizeTextAlign(value: unknown): SelectableTextAlign | undefined {
  if (value === 'left' || value === 'center' || value === 'right') return value;
  return undefined;
}

export function extractLinkUrl(event: unknown): string | undefined {
  if (typeof event === 'string') return event.length > 0 ? event : undefined;
  if (event === null || typeof event !== 'object') return undefined;
  const record = event as Record<string, unknown>;
  if (typeof record.url === 'string' && record.url.length > 0) return record.url;
  const nativeEvent = record.nativeEvent;
  if (typeof nativeEvent === 'string') return nativeEvent.length > 0 ? nativeEvent : undefined;
  if (nativeEvent !== null && typeof nativeEvent === 'object') {
    const nested = (nativeEvent as Record<string, unknown>).url;
    if (typeof nested === 'string' && nested.length > 0) return nested;
  }
  return undefined;
}

export function isSelectableTextAvailable(platformOS: string, nativeModule: unknown): boolean {
  return platformOS === 'ios' && nativeModule != null;
}

export function runStyle(run: SelectableRun, monoFontFamily?: string): TextStyle {
  return {
    fontWeight: run.bold ? '700' : undefined,
    fontStyle: run.italic ? 'italic' : undefined,
    textDecorationLine: run.strikethrough ? 'line-through' : undefined,
    fontFamily: run.monospace ? (monoFontFamily ?? 'Menlo') : undefined,
    color: run.color,
    fontSize: run.fontSize,
    lineHeight: run.lineHeight,
  };
}
