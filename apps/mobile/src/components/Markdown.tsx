import { Lexer, type Token, type Tokens } from 'marked';
import { Fragment, memo, useMemo, type ReactNode } from 'react';
import { Linking, ScrollView, StyleSheet, View } from 'react-native';
import { SelectableText } from './SelectableText';
import { inlineTokensToRuns } from './markdownRuns';
import type { SelectableRun, SelectableTextAlign } from './selectableTextContract';
import { Text } from './Text';
import { radius, type as scale, useTheme, type Theme } from './theme';
import { VisualizeBlock } from './VisualizeBlock';
import { visualizeSource } from './visualizeMarkdown';

export const Markdown = memo(function Markdown({
  text,
  streaming = false,
}: {
  text: string;
  streaming?: boolean;
}) {
  const t = useTheme();
  const tokens = useMemo(() => {
    try {
      return Lexer.lex(text, { gfm: true, breaks: true });
    } catch {
      return null;
    }
  }, [text]);
  if (!tokens) {
    return <SelectableText variant="reading" text={text} />;
  }
  return <View style={styles.root}>{blocks(tokens, t, streaming)}</View>;
});

function blocks(tokens: Token[], t: Theme, streaming: boolean): ReactNode[] {
  return tokens.map((token, i) => <Fragment key={i}>{block(token, t, streaming)}</Fragment>);
}

function block(token: Token, t: Theme, streaming: boolean): ReactNode {
  switch (token.type) {
    case 'space':
      return null;
    case 'paragraph':
      return (
        <SelectableText
          variant="reading"
          runs={inlineRuns((token as Tokens.Paragraph).tokens, t)}
          onLinkPress={openLink}
        />
      );
    case 'text': {
      const tk = token as Tokens.Text;
      return tk.tokens ? (
        <SelectableText variant="reading" runs={inlineRuns(tk.tokens, t)} onLinkPress={openLink} />
      ) : (
        <SelectableText variant="reading" text={tk.text} />
      );
    }
    case 'heading': {
      const tk = token as Tokens.Heading;
      const variant = tk.depth === 1 ? 'title2' : tk.depth === 2 ? 'title3' : 'headline';
      return (
        <SelectableText
          variant={variant}
          weight="bold"
          runs={inlineRuns(tk.tokens, t)}
          onLinkPress={openLink}
          style={styles.heading}
        />
      );
    }
    case 'code': {
      const tk = token as Tokens.Code;
      const fallback = <CodeBlock token={tk} theme={t} />;
      const source = visualizeSource(tk, streaming);
      return source === null ? fallback : <VisualizeBlock source={source} fallback={fallback} />;
    }
    case 'blockquote': {
      const tk = token as Tokens.Blockquote;
      return (
        <View style={[styles.quote, { borderLeftColor: t.borderStrong }]}>
          {blocks(tk.tokens, t, streaming)}
        </View>
      );
    }
    case 'list':
      return list(token as Tokens.List, t, streaming);
    case 'hr':
      return <View style={[styles.hr, { backgroundColor: t.border }]} />;
    case 'table':
      return table(token as Tokens.Table, t);
    case 'html':
      return <SelectableText variant="reading" tone="secondary" text={(token as Tokens.HTML).text.trim()} />;
    default:
      return 'text' in token && typeof token.text === 'string' ? (
        <SelectableText variant="reading" text={token.text} />
      ) : null;
  }
}

function CodeBlock({ token: tk, theme: t }: { token: Tokens.Code; theme: Theme }) {
  return (
    <View style={[styles.codeBlock, { backgroundColor: t.elevated, borderColor: t.border }]}>
      {tk.lang ? (
        <Text variant="caption" tone="tertiary" style={styles.codeLang}>
          {tk.lang}
        </Text>
      ) : null}
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.codeScroll}>
        <SelectableText variant="footnote" weight="mono" text={tk.text} style={{ lineHeight: 20 }} />
      </ScrollView>
    </View>
  );
}

function list(token: Tokens.List, t: Theme, streaming: boolean): ReactNode {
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
            <View style={styles.itemBody}>
              {blocks(item.tokens.filter((x) => x.type !== 'checkbox'), t, streaming)}
            </View>
          </View>
        );
      })}
    </View>
  );
}

function table(token: Tokens.Table, t: Theme): ReactNode {
  const align = (a: Tokens.TableCell['align']): SelectableTextAlign => (a === 'right' ? 'right' : a === 'center' ? 'center' : 'left');
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false}>
      <View style={[styles.table, { borderColor: t.border }]}>
        <View style={[styles.tr, { backgroundColor: t.elevated, borderBottomColor: t.border }]}>
          {token.header.map((cell, i) => (
            <SelectableText
              key={i}
              variant="subhead"
              weight="semibold"
              runs={inlineRuns(cell.tokens, t)}
              onLinkPress={openLink}
              textAlign={align(cell.align)}
              style={styles.td}
            />
          ))}
        </View>
        {token.rows.map((row, r) => (
          <View key={r} style={[styles.tr, r < token.rows.length - 1 && { borderBottomColor: t.border, borderBottomWidth: StyleSheet.hairlineWidth }]}>
            {row.map((cell, i) => (
              <SelectableText
                key={i}
                variant="subhead"
                runs={inlineRuns(cell.tokens, t)}
                onLinkPress={openLink}
                textAlign={align(cell.align)}
                style={styles.td}
              />
            ))}
          </View>
        ))}
      </View>
    </ScrollView>
  );
}

function inlineRuns(tokens: Token[] | undefined, t: Theme): SelectableRun[] {
  return inlineTokensToRuns(tokens, {
    codeColor: t.code,
    codeFontSize: scale.reading.fontSize - 1.5,
    linkColor: t.accentBlue,
  });
}

function openLink(href: string): void {
  if (/^(https?:|mailto:)/i.test(href)) void Linking.openURL(href);
}

const styles = StyleSheet.create({
  root: { gap: 12 },
  heading: { marginTop: 4 },
  codeBlock: { borderRadius: radius.lg, borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden' },
  codeLang: { paddingHorizontal: 14, paddingTop: 10 },
  codeScroll: { paddingHorizontal: 14, paddingVertical: 12 },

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
