import type { Token, Tokens } from 'marked';
import type { SelectableRun } from './selectableTextContract';

type Options = { codeColor: string; codeFontSize: number; linkColor: string };
type Inherited = Omit<SelectableRun, 'text'>;

const ENTITIES: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'" };

export function decodeEntities(text: string): string {
  return text.replace(/&(amp|lt|gt|quot|#39);/g, (match) => ENTITIES[match] ?? match);
}

export function inlineTokensToRuns(tokens: Token[] | undefined, opts: Options): SelectableRun[] {
  const runs: SelectableRun[] = [];
  if (tokens) visit(tokens, {}, opts, runs);
  return runs;
}

function visit(tokens: Token[], inherited: Inherited, opts: Options, out: SelectableRun[]): void {
  for (const token of tokens) {
    switch (token.type) {
      case 'text': {
        const tk = token as Tokens.Text;
        if (tk.tokens) visit(tk.tokens, inherited, opts, out);
        else emit(out, inherited, decodeEntities(tk.text));
        break;
      }
      case 'escape':
        emit(out, inherited, decodeEntities((token as Tokens.Escape).text));
        break;
      case 'strong':
        visit((token as Tokens.Strong).tokens, { ...inherited, bold: true }, opts, out);
        break;
      case 'em':
        visit((token as Tokens.Em).tokens, { ...inherited, italic: true }, opts, out);
        break;
      case 'del':
        visit((token as Tokens.Del).tokens, { ...inherited, strikethrough: true }, opts, out);
        break;
      case 'codespan':
        emit(
          out,
          { ...inherited, monospace: true, color: opts.codeColor, fontSize: opts.codeFontSize },
          decodeEntities((token as Tokens.Codespan).text),
        );
        break;
      case 'link': {
        const tk = token as Tokens.Link;
        visit(tk.tokens, { ...inherited, link: tk.href, color: opts.linkColor }, opts, out);
        break;
      }
      case 'image': {
        const tk = token as Tokens.Image;
        emit(out, { ...inherited, link: tk.href, color: opts.linkColor }, `🖼 ${tk.text || tk.href}`);
        break;
      }
      case 'br':
        emit(out, inherited, '\n');
        break;
      case 'html':
        emit(out, inherited, (token as Tokens.HTML).text);
        break;
      default:
        if ('text' in token && typeof token.text === 'string') emit(out, inherited, decodeEntities(token.text));
    }
  }
}

function emit(out: SelectableRun[], inherited: Inherited, text: string): void {
  if (text.length > 0) out.push({ text, ...inherited });
}
