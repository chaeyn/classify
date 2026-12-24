import {
  createElement,
  Fragment,
  isValidElement,
  useEffect,
  useState,
  type ComponentProps,
  type ReactElement,
  type ReactNode,
} from 'react'
import { jsx, jsxs } from 'react/jsx-runtime'
import { toJsxRuntime } from 'hast-util-to-jsx-runtime'
import type { Root } from 'hast'
import remarkParse from 'remark-parse'
import remarkRehype from 'remark-rehype'
import { unified } from 'unified'
import type { Components } from 'react-markdown'
import type { TeamMemberName } from '../../shared/teamRouting'
import { retainCodeBlockSelectAll } from './codeBlockSelect'
import {
  chatRemarkPlugins,
  Markdown,
  markdownComponents,
  markdownUrlAttributes,
  markdownUrlTransform,
  rehypePlugins,
  remarkPlugins,
} from './Markdown'

type Rendered = {
  text: string
  length: number
  closed: ReactNode[]
  live: ReactNode[]
}

type HastNode = {
  type: string
  value?: string
  tagName?: string
  properties?: Record<string, unknown>
  children?: HastNode[]
  position?: {
    start?: { offset?: number }
    end?: { offset?: number }
  }
}

type Block = {
  startIndex: number
  endIndex: number
  startOffset: number
  endOffset: number
}

type MarkdownOptions = {
  breaks: boolean
  streaming: boolean
  mentionMembers?: readonly TeamMemberName[]
  mentionTeams?: readonly TeamMemberName[]
}

type MarkdownTree = { type: string; children?: MarkdownTree[] }

function hasDefinition(node: MarkdownTree): boolean {
  if (node.type === 'definition' || node.type === 'footnoteDefinition') return true
  return node.children?.some((child) => hasDefinition(child)) ?? false
}

function remarkDetectDefinitions() {
  return (tree: MarkdownTree, file: { data: Record<string, unknown> }) => {
    if (hasDefinition(tree)) file.data.hasDefinition = true
  }
}

function createProcessor(breaks: boolean) {
  return unified()
    .use(remarkParse)
    .use((breaks ? chatRemarkPlugins : remarkPlugins) ?? [])
    .use(remarkDetectDefinitions)
    .use(remarkRehype, { allowDangerousHtml: true })
    .use(rehypePlugins ?? [])
}

const processors = new Map<boolean, ReturnType<typeof createProcessor>>()

function processorFor(breaks: boolean) {
  let processor = processors.get(breaks)
  if (!processor) {
    processor = createProcessor(breaks)
    processors.set(breaks, processor)
  }
  return processor
}

function transformUrls(
  node: HastNode,
  transform: (value: string, key: string, node: never) => string | null | undefined,
): void {
  if (!node.children) return
  for (let index = 0; index < node.children.length; index += 1) {
    const child = node.children[index]
    if (!child) continue
    if (child.type === 'raw') {
      node.children[index] = { type: 'text', value: child.value ?? '' }
      continue
    }
    if (child.type === 'element' && child.properties && child.tagName) {
      for (const [key, tags] of Object.entries(markdownUrlAttributes)) {
        if (!Object.hasOwn(child.properties, key)) continue
        if (tags === null || tags.includes(child.tagName)) {
          child.properties[key] = transform(
            String(child.properties[key] || ''),
            key,
            child as never,
          )
        }
      }
    }
    transformUrls(child, transform)
  }
}

function renderChildren(root: HastNode, components: Components): ReactNode[] | null {
  const result = toJsxRuntime(root as unknown as Root, {
    Fragment,
    components,
    ignoreInvalidStyle: true,
    jsx,
    jsxs,
    passKeys: true,
    passNode: true,
  }) as unknown as ReactElement<{ children?: ReactNode }> | null
  if (!result || !isValidElement(result)) return null
  const children = (result.props as { children?: ReactNode }).children
  const list = children === undefined ? [] : Array.isArray(children) ? children : [children]
  return list.length === (root.children?.length ?? 0) ? list : null
}

function topLevelBlocks(root: HastNode, baseOffset: number): Block[] | null {
  const content: number[] = []
  root.children?.forEach((node, index) => {
    if (node.type === 'text' && (node.value ?? '').trim() === '') return
    content.push(index)
  })
  if (content.length === 0) return []
  const blocks: Block[] = []
  for (let at = 0; at < content.length; at += 1) {
    const index = content[at]
    if (index === undefined) return null
    const node = root.children?.[index]
    const start = node?.position?.start?.offset
    const end = node?.position?.end?.offset
    if (!node || typeof start !== 'number' || typeof end !== 'number') return null
    blocks.push({
      startIndex: at === 0 ? 0 : index,
      endIndex: content[at + 1] ?? root.children?.length ?? 0,
      startOffset: baseOffset + start,
      endOffset: baseOffset + end,
    })
  }
  return blocks
}

function blockNode(nodes: ReactNode[], block: Block): ReactNode {
  return createElement(
    Fragment,
    { key: block.startOffset },
    ...nodes.slice(block.startIndex, block.endIndex),
  )
}

function buildRendered(
  previous: Rendered | null,
  text: string,
  options: MarkdownOptions,
): Rendered | null {
  const reuse =
    previous !== null &&
    text.length >= previous.length &&
    text.startsWith(previous.text.slice(0, previous.length))
  const baseOffset = reuse ? previous.length : 0
  const closed = reuse ? previous.closed : []
  const slice = text.slice(baseOffset)
  const processor = processorFor(options.breaks)
  const file = { value: slice, data: {} as Record<string, unknown>, toString: () => slice }
  const root = processor.runSync(processor.parse(file), file) as unknown as HastNode
  if (file.data.hasDefinition) return null
  const blocks = topLevelBlocks(root, baseOffset)
  if (blocks === null) return null
  transformUrls(
    root,
    markdownUrlTransform as (value: string, key: string, node: never) => string | null | undefined,
  )
  const components = markdownComponents(
    options.mentionMembers,
    options.mentionTeams,
    options.streaming,
  )
  const nodes = renderChildren(root, components)
  if (nodes === null) return null
  const closedCount = Math.max(0, blocks.length - 2)
  if (closedCount === 0) {
    return {
      text,
      length: baseOffset,
      closed,
      live: blocks.map((block) => blockNode(nodes, block)),
    }
  }
  const lastClosed = blocks[closedCount - 1]
  if (!lastClosed) return null
  return {
    text,
    length: lastClosed.endOffset,
    closed: [...closed, ...blocks.slice(0, closedCount).map((block) => blockNode(nodes, block))],
    live: blocks.slice(closedCount).map((block) => blockNode(nodes, block)),
  }
}

export function StreamingMarkdown({
  text,
  mentionMembers,
  mentionTeams,
  breaks = false,
}: ComponentProps<typeof Markdown>) {
  useEffect(() => retainCodeBlockSelectAll(), [])
  const [rendered, setRendered] = useState<Rendered | null>(null)
  const nextOptions: MarkdownOptions = {
    breaks,
    streaming: true,
    mentionMembers,
    mentionTeams,
  }
  const [options, setOptions] = useState<MarkdownOptions>(nextOptions)
  const optionsChanged =
    options.breaks !== breaks ||
    options.streaming !== true ||
    options.mentionMembers !== mentionMembers ||
    options.mentionTeams !== mentionTeams
  if (optionsChanged) setOptions(nextOptions)
  let current = optionsChanged ? null : rendered
  let fallback = false
  if (current === null || current.text !== text) {
    const next = buildRendered(current, text, nextOptions)
    if (next === null) {
      fallback = true
      if (rendered !== null) setRendered(null)
    } else {
      current = next
      setRendered(next)
    }
  }
  if (fallback) {
    return (
      <Markdown
        text={text}
        mentionMembers={mentionMembers}
        mentionTeams={mentionTeams}
        breaks={breaks}
        streaming
      />
    )
  }
  return (
    <div className="markdown">
      {current?.closed}
      {current?.live}
    </div>
  )
}
