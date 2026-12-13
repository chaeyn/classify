import { Lexer, type Token, type Tokens } from 'marked';
import { Fragment, memo, useMemo, type ReactNode } from 'react';
import { Linking, Text as Span, ScrollView, StyleSheet, View, type TextStyle } from 'react-native';
import { Text } from './Text';
import { font, radius, type as scale, useTheme, type Theme } from './theme';

export const Markdown = memo(function Markdown({ text }: { text: string }) {
  const t = useTheme();
  const tokens = useMemo(() => {
    try {
      return Lexer.lex(text, { gfm: true, breaks: true });
    } catch {
      return null;
    }
  }, [text]);
  if (!tokens) {
    return (
      <Text variant="reading" selectable>
        {text}
      </Text>
    );
  }
  return <View style={styles.root}>{blocks(tokens, t)}</View>;
});

function blocks(tokens: Token[], t: Theme): ReactNode[] {
  return tokens.map((token, i) => <Fragment key={i}>{block(token, t)}</Fragment>);
}

function block(token: Token, t: Theme): ReactNode {
  switch (token.type) {
    case 'space':
      return null;
    case 'paragraph':
      return (
        <Text variant="reading" selectable>
          {inline((token as Tokens.Paragraph).tokens, t)}
        </Text>
      );
    case 'text': {
      const tk = token as Tokens.Text;
      return (
        <Text variant="reading" selectable>
          {tk.tokens ? inline(tk.tokens, t) : tk.text}
        </Text>
      );
    }
    case 'heading': {
      const tk = token as Tokens.Heading;
      const variant = tk.depth === 1 ? 'title2' : tk.depth === 2 ? 'title3' : 'headline';
      return (
        <Text variant={variant} weight="bold" selectable style={styles.heading}>
          {inline(tk.tokens, t)}
        </Text>
      );
    }
    case 'code': {
      const tk = token as Tokens.Code;
      return (
        <View style={[styles.codeBlock, { backgroundColor: t.elevated, borderColor: t.border }]}>
          {tk.lang ? (
            <Text variant="caption" tone="tertiary" style={styles.codeLang}>
              {tk.lang}
            </Text>
          ) : null}
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.codeScroll}>
            <Text variant="footnote" weight="mono" selectable style={{ lineHeight: 20 }}>
              {tk.text}
            </Text>
          </ScrollView>
        </View>
      );
    }
    case 'blockquote': {
      const tk = token as Tokens.Blockquote;
      return <View style={[styles.quote, { borderLeftColor: t.borderStrong }]}>{blocks(tk.tokens, t)}</View>;
    }
    case 'list':
      return list(token as Tokens.List, t);
    case 'hr':
      return <View style={[styles.hr, { backgroundColor: t.border }]} />;
    case 'table':
      return table(token as Tokens.Table, t);
    case 'html':
      return (
        <Text variant="reading" tone="secondary" selectable>
          {(token as Tokens.HTML).text.trim()}
        </Text>
      );
    default:
      return 'text' in token && typeof token.text === 'string' ? (
        <Text variant="reading" selectable>
          {token.text}
        </Text>
      ) : null;
  }
}

function list(token: Tokens.List, t: Theme): ReactNode {
  const start = typeof token.start === 'number' ? token.start : 1;
  const markerWidth = token.ordered ? Math.max(22, String(start + token.items.length - 1).length * 10 + 14) : 22;
  return (
    <View style={styles.list}>
      {token.items.map((item, i) => {
        const marker = item.task ? (item.checked ? '☑' : '☐') : token.ordered ? `${start + i}.` : '•';
        return (
          <View key={i} style={styles.item}>
            <Text
              variant="reading"
              tone="tertiary"
              numberOfLines={1}
              style={[styles.marker, { width: markerWidth }, token.ordered && { fontVariant: ['tabular-nums'] }]}
            >
              {marker}
            </Text>
            <View style={styles.itemBody}>{blocks(item.tokens.filter((x) => x.type !== 'checkbox'), t)}</View>
          </View>
        );
      })}
    </View>
  );
}

function table(token: Tokens.Table, t: Theme): ReactNode {
  const align = (a: Tokens.TableCell['align']): TextStyle['textAlign'] => (a === 'right' ? 'right' : a === 'center' ? 'center' : 'left');
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false}>
      <View style={[styles.table, { borderColor: t.border }]}>
        <View style={[styles.tr, { backgroundColor: t.elevated, borderBottomColor: t.border }]}>
          {token.header.map((cell, i) => (
            <Text key={i} variant="subhead" weight="semibold" selectable style={[styles.td, { textAlign: align(cell.align) }]}>
              {inline(cell.tokens, t)}
            </Text>
          ))}
        </View>
        {token.rows.map((row, r) => (
          <View key={r} style={[styles.tr, r < token.rows.length - 1 && { borderBottomColor: t.border, borderBottomWidth: StyleSheet.hairlineWidth }]}>
            {row.map((cell, i) => (
              <Text key={i} variant="subhead" selectable style={[styles.td, { textAlign: align(cell.align) }]}>
                {inline(cell.tokens, t)}
              </Text>
            ))}
          </View>
        ))}
      </View>
    </ScrollView>
  );
}

function inline(tokens: Token[] | undefined, t: Theme): ReactNode[] {
  if (!tokens) return [];
  return tokens.map((token, i) => <Fragment key={i}>{span(token, t)}</Fragment>);
}

function span(token: Token, t: Theme): ReactNode {
  switch (token.type) {
    case 'text': {
      const tk = token as Tokens.Text;
      return tk.tokens ? inline(tk.tokens, t) : decode(tk.text);
    }
    case 'escape':
      return decode((token as Tokens.Escape).text);
    case 'strong':
      return <Span style={{ fontWeight: '700' }}>{inline((token as Tokens.Strong).tokens, t)}</Span>;
    case 'em':
      return <Span style={{ fontStyle: 'italic' }}>{inline((token as Tokens.Em).tokens, t)}</Span>;
    case 'del':
      return <Span style={{ textDecorationLine: 'line-through' }}>{inline((token as Tokens.Del).tokens, t)}</Span>;
    case 'codespan':
      return (
        <Span style={[styles.codespan, { color: t.code }]}>{decode((token as Tokens.Codespan).text)}</Span>
      );
    case 'link': {
      const tk = token as Tokens.Link;
      return (
        <Span style={{ color: t.accentBlue }} onPress={() => openLink(tk.href)} suppressHighlighting>
          {inline(tk.tokens, t)}
        </Span>
      );
    }
    case 'image': {
      const tk = token as Tokens.Image;
      return (
        <Span style={{ color: t.accentBlue }} onPress={() => openLink(tk.href)}>
          {`🖼 ${tk.text || tk.href}`}
        </Span>
      );
    }
    case 'br':
      return '\n';
    case 'html':
      return (token as Tokens.HTML).text;
    default:
      return 'text' in token && typeof token.text === 'string' ? decode(token.text) : null;
  }
}

function openLink(href: string): void {
  if (/^(https?:|mailto:)/i.test(href)) void Linking.openURL(href);
}

const ENTITIES: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'" };
function decode(text: string): string {
  return text.replace(/&(amp|lt|gt|quot|#39);/g, (m) => ENTITIES[m] ?? m);
}

const styles = StyleSheet.create({
  root: { gap: 12 },
  heading: { marginTop: 4 },
  codeBlock: { borderRadius: radius.lg, borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden' },
  codeLang: { paddingHorizontal: 14, paddingTop: 10 },
  codeScroll: { paddingHorizontal: 14, paddingVertical: 12 },

  codespan: { fontFamily: font.mono, fontSize: scale.reading.fontSize - 1.5 },
  quote: { borderLeftWidth: 3, paddingLeft: 12, gap: 8 },
  list: { gap: 6 },
  item: { flexDirection: 'row' },
  marker: { flexShrink: 0 },
  itemBody: { flex: 1, gap: 6 },
  hr: { height: StyleSheet.hairlineWidth, marginVertical: 4 },
  table: { borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.md, overflow: 'hidden' },
  tr: { flexDirection: 'row', borderBottomWidth: StyleSheet.hairlineWidth },
  td: { minWidth: 96, maxWidth: 240, paddingHorizontal: 12, paddingVertical: 8 },
});
