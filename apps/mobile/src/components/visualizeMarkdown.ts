import type { Tokens } from 'marked';
import { isVisualizeLanguage, prepareVisualize, type VisualizePalette } from '../visualize';

export const VISUALIZE_MIN_HEIGHT = 24;
export const VISUALIZE_MAX_HEIGHT = 640;
export const VISUALIZE_PLACEHOLDER_HEIGHT = 48;

const VISUALIZE_FONT = 'system-ui, -apple-system, sans-serif';

export interface VisualizeThemeColors {
  readonly card: string;
  readonly elevated: string;
  readonly text: string;
  readonly textSecondary: string;
  readonly border: string;
  readonly accentBlue: string;
  readonly success: string;
  readonly warn: string;
  readonly danger: string;
}

export function visualizePalette(theme: VisualizeThemeColors, fontSize: number): VisualizePalette {
  return {
    card: theme.card,
    card2: theme.elevated,
    fg: theme.text,
    muted: theme.textSecondary,
    border: theme.border,
    accent: theme.accentBlue,
    good: theme.success,
    warn: theme.warn,
    bad: theme.danger,
    font: VISUALIZE_FONT,
    fontSize: `${fontSize}px`,
  };
}

export function visualizeSource(token: Tokens.Code, streaming = false): string | null {
  if (streaming) return null;
  if (token.codeBlockStyle === 'indented') return null;
  if (token.lang === undefined || !isVisualizeLanguage(token.lang)) return null;
  return token.text;
}

export function prepareVisualizeBlock(
  source: string,
  palette: VisualizePalette,
  scriptNonce: string,
): string | null {
  const result = prepareVisualize(source, palette, scriptNonce);
  return 'html' in result ? result.html : null;
}

export function parseVisualizeHeightMessage(message: string): number | null {
  let payload: unknown;
  try {
    payload = JSON.parse(message);
  } catch {
    return null;
  }
  if (typeof payload !== 'object' || payload === null) return null;
  const record = payload as { readonly type?: unknown; readonly height?: unknown };
  if (record.type !== 'viz-height') return null;
  if (typeof record.height !== 'number' || !Number.isFinite(record.height)) return null;
  return Math.min(VISUALIZE_MAX_HEIGHT, Math.max(VISUALIZE_MIN_HEIGHT, record.height));
}
