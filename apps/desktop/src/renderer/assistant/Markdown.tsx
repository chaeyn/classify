import {
  Children,
  createContext,
  createElement,
  memo,
  useContext,
  useEffect,
  useMemo,
  type ComponentPropsWithoutRef,
  type ReactNode,
} from 'react'
import ReactMarkdown, { type Components, type Options } from 'react-markdown'
import rehypeHighlight from 'rehype-highlight'
import remarkGfm from 'remark-gfm'
import type { TeamMemberName } from '../../shared/teamRouting'
import { MarkdownLink } from '../links/MarkdownLink'
import { retainCodeBlockSelectAll } from './codeBlockSelect'
import { remarkKoreanStrong } from './koreanStrong'
import { MentionText } from './MentionText'
import { NOTE_LINK_PREFIX, NoteLinkContext } from './noteLink'
import { remarkSoftBreaks } from './softBreaks'

export const remarkPlugins: Options['remarkPlugins'] = [[remarkGfm, { singleTilde: false }]]
export const chatRemarkPlugins: Options['remarkPlugins'] = [
  ...remarkPlugins,
  remarkKoreanStrong,
  remarkSoftBreaks,
]
const highlight = rehypeHighlight()
export const rehypePlugins = [() => highlight]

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

function MarkdownPre({
  node: _node,
  ...props
}: ComponentPropsWithoutRef<'pre'> & { node?: unknown }) {
  return (
    // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
    <pre {...props} tabIndex={0} />
  )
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

function mentionComponents(mentionable: Mentionable): Components {
  return {
    ...baseComponents,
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
): Components {
  return (mentionMembers && mentionMembers.length > 0) || (mentionTeams && mentionTeams.length > 0)
    ? mentionComponents({ members: mentionMembers ?? [], teams: mentionTeams ?? [] })
    : baseComponents
}

export { defaultUrlTransform as markdownUrlTransform } from 'react-markdown'
export { urlAttributes as markdownUrlAttributes } from 'html-url-attributes'

export const Markdown = memo(function Markdown({
  text,
  mentionMembers,
  mentionTeams,
  breaks = false,
}: {
  text: string
  mentionMembers?: readonly TeamMemberName[]
  mentionTeams?: readonly TeamMemberName[]
  breaks?: boolean
}) {
  const components = useMemo(
    () => markdownComponents(mentionMembers, mentionTeams),
    [mentionMembers, mentionTeams],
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
