import {
  Children,
  createContext,
  createElement,
  memo,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentPropsWithoutRef,
  type ReactNode,
} from 'react'
import ReactMarkdown, { type Components, type Options } from 'react-markdown'
import rehypeHighlight from 'rehype-highlight'
import remarkGfm from 'remark-gfm'
import { isVisualizeLanguage } from '@chaeyn/classify-visualize'
import type { TeamMemberName } from '../../shared/teamRouting'
import { writeClipboardText } from '../clipboard'
import { useT } from '../i18n'
import { MarkdownLink } from '../links/MarkdownLink'
import { retainCodeBlockSelectAll } from './codeBlockSelect'
import { Icon } from './icons'
import { remarkKoreanStrong } from './koreanStrong'
import { remarkPipeTables } from './pipeTables'
import { MentionText } from './MentionText'
import { NOTE_LINK_PREFIX, NoteLinkContext } from './noteLink'
import { remarkSoftBreaks } from './softBreaks'
import { ThreadContext } from './thread-context'
import { showToast } from './toasts'
import { VisualizeFigure, VisualizePlaceholder } from './VisualizeFigure'
import { remarkWhitespaceStrong } from './whitespaceStrong'

export const remarkPlugins: Options['remarkPlugins'] = [[remarkGfm, { singleTilde: false }]]
export const chatRemarkPlugins: Options['remarkPlugins'] = [
  ...remarkPlugins,
  remarkKoreanStrong,
  remarkWhitespaceStrong,
  remarkPipeTables,
  remarkSoftBreaks,
]
const highlight = rehypeHighlight()
export const rehypePlugins: Options['rehypePlugins'] = [() => highlight]

const BlockquoteContext = createContext(false)

function MarkdownAnchor({ href, children }: { href?: string; children?: ReactNode }) {
  const openNote = useContext(NoteLinkContext)
  if (openNote && href?.startsWith(NOTE_LINK_PREFIX)) {
    const target = decodeURIComponent(href.slice(NOTE_LINK_PREFIX.length))
    return (
      <button type="button" className="md-note-link" onClick={() => openNote(target)}>
        {children}
      </button>
    )
  }
  return <MarkdownLink href={href}>{children}</MarkdownLink>
}

type HastLike = {
  readonly type?: string
  readonly tagName?: string
  readonly properties?: Record<string, unknown>
  readonly data?: Record<string, unknown>
  readonly children?: readonly HastLike[]
  readonly value?: string
}

function asHast(value: unknown): HastLike | null {
  return typeof value === 'object' && value !== null ? (value as HastLike) : null
}

function hastText(node: HastLike): string {
  if (node.type === 'text') return node.value ?? ''
  return (node.children ?? []).map(hastText).join('')
}

function visualizeSource(node: unknown): string | null {
  const pre = asHast(node)
  if (pre === null || pre.tagName !== 'pre') return null
  const children = pre.children ?? []
  if (children.length !== 1) return null
  const code = children[0]
  if (code === undefined || code.tagName !== 'code') return null
  const meta = code.data?.['meta']
  if (typeof meta === 'string' ? meta.trim().length > 0 : meta !== undefined && meta !== null) {
    return null
  }
  const className = code.properties?.['className']
  const classes = Array.isArray(className)
    ? className.map(String)
    : typeof className === 'string'
      ? className.split(/\s+/)
      : []
  const languageClass = classes.find((name) => name.startsWith('language-'))
  if (languageClass === undefined) return null
  if (!isVisualizeLanguage(languageClass.slice('language-'.length))) return null
  return hastText(code)
}

function codeBlockSource(node: unknown): string | null {
  const pre = asHast(node)
  if (pre === null || pre.tagName !== 'pre') return null
  const code = (pre.children ?? []).find((child) => child.tagName === 'code')
  return code ? hastText(code) : null
}

function codeBlockLines(text: string): number {
  const normalized = text.replace(/\r\n?/g, '\n')
  const body = normalized.endsWith('\n') ? normalized.slice(0, -1) : normalized
  return body.split('\n').length
}

function CodeCopyButton({ text }: { text: string }) {
  const t = useT()
  const announce = useContext(ThreadContext).announce
  const [copied, setCopied] = useState(false)
  const reset = useRef<number | undefined>(undefined)
  useEffect(() => () => window.clearTimeout(reset.current), [])
  const copy = () => {
    void writeClipboardText(text)
      .then(() => {
        setCopied(true)
        announce(t('chat.codeBlock.copied'))
        window.clearTimeout(reset.current)
        reset.current = window.setTimeout(() => setCopied(false), 1200)
      })
      .catch(() => {
        showToast(t('chat.message.copyFailed'))
      })
  }
  return (
    <button
      type="button"
      className="md-code-copy"
      aria-label={t('chat.codeBlock.copy')}
      data-copied={copied || undefined}
      onClick={copy}
    >
      <Icon name={copied ? 'check' : 'copy'} size={14} />
    </button>
  )
}

type CodeBlockPreProps = ComponentPropsWithoutRef<'pre'> & { copyText?: string | null }

function CodeBlockPre({ children, copyText, ...props }: CodeBlockPreProps) {
  const copyable = typeof copyText === 'string'
  const lines = copyable ? codeBlockLines(copyText) : 1
  return (
    <div
      className="md-code-block"
      data-lines={copyable ? (lines > 1 ? 'multi' : 'single') : undefined}
    >
      {/* eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex */}
      <pre {...props} tabIndex={0}>
        {children}
      </pre>
      {copyable && <CodeCopyButton text={copyText} />}
    </div>
  )
}

type PreProps = ComponentPropsWithoutRef<'pre'> & { node?: unknown }

function MarkdownPre({ node, children, ...props }: PreProps) {
  const source = visualizeSource(node)
  if (source !== null) {
    return (
      <VisualizeFigure
        source={source}
        fallback={<CodeBlockPre {...props}>{children}</CodeBlockPre>}
      />
    )
  }
  return (
    <CodeBlockPre {...props} copyText={codeBlockSource(node)}>
      {children}
    </CodeBlockPre>
  )
}

function StreamingMarkdownPre({ node, children, ...props }: PreProps) {
  if (visualizeSource(node) !== null) return <VisualizePlaceholder />
  return <CodeBlockPre {...props}>{children}</CodeBlockPre>
}

function MarkdownTable({
  node: _node,
  ...props
}: ComponentPropsWithoutRef<'table'> & { node?: unknown }) {
  return (
    <div className="markdown-table">
      <table {...props} />
    </div>
  )
}

const baseComponents: Components = {
  a: ({ href, children }) => <MarkdownAnchor href={href}>{children}</MarkdownAnchor>,
  img: ({ alt }) => <span className="md-image-alt">{alt ? `[${alt}]` : '[image]'}</span>,
  pre: MarkdownPre,
  table: MarkdownTable,
}

type Mentionable = {
  members: readonly TeamMemberName[]
  teams: readonly TeamMemberName[]
}

function renderWithMentions(children: ReactNode, { members, teams }: Mentionable): ReactNode {
  return Children.map(children, (child) =>
    typeof child === 'string' ? (
      <MentionText text={child} members={members} teams={teams} />
    ) : (
      child
    ),
  )
}

function mentionNode<T extends 'p' | 'li' | 'td' | 'th' | 'strong' | 'em' | 'del'>(
  tag: T,
  mentionable: Mentionable,
) {
  return function MentionNode({
    children,
    node: _node,
    ...props
  }: ComponentPropsWithoutRef<T> & { node?: unknown }) {
    const quoted = useContext(BlockquoteContext)
    return createElement(tag, props, quoted ? children : renderWithMentions(children, mentionable))
  }
}

function mentionComponents(mentionable: Mentionable, base: Components): Components {
  return {
    ...base,
    blockquote: ({ children, node: _node, ...props }) => (
      <blockquote {...props}>
        <BlockquoteContext.Provider value={true}>{children}</BlockquoteContext.Provider>
      </blockquote>
    ),
    p: mentionNode('p', mentionable),
    li: mentionNode('li', mentionable),
    td: mentionNode('td', mentionable),
    th: mentionNode('th', mentionable),
    strong: mentionNode('strong', mentionable),
    em: mentionNode('em', mentionable),
    del: mentionNode('del', mentionable),
  }
}

export function markdownComponents(
  mentionMembers?: readonly TeamMemberName[],
  mentionTeams?: readonly TeamMemberName[],
  streaming = false,
): Components {
  const base = streaming ? { ...baseComponents, pre: StreamingMarkdownPre } : baseComponents
  return (mentionMembers && mentionMembers.length > 0) || (mentionTeams && mentionTeams.length > 0)
    ? mentionComponents({ members: mentionMembers ?? [], teams: mentionTeams ?? [] }, base)
    : base
}

export { defaultUrlTransform as markdownUrlTransform } from 'react-markdown'
export { urlAttributes as markdownUrlAttributes } from 'html-url-attributes'

export const Markdown = memo(function Markdown({
  text,
  mentionMembers,
  mentionTeams,
  breaks = false,
  streaming = false,
}: {
  text: string
  mentionMembers?: readonly TeamMemberName[]
  mentionTeams?: readonly TeamMemberName[]
  breaks?: boolean
  streaming?: boolean
}) {
  const components = useMemo(
    () => markdownComponents(mentionMembers, mentionTeams, streaming),
    [mentionMembers, mentionTeams, streaming],
  )
  useEffect(() => retainCodeBlockSelectAll(), [])
  return (
    <div className="markdown">
      <ReactMarkdown
        remarkPlugins={breaks ? chatRemarkPlugins : remarkPlugins}
        rehypePlugins={rehypePlugins}
        components={components}
      >
        {text}
      </ReactMarkdown>
    </div>
  )
})
