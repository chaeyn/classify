import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')
const panelCss = read('./renderer/assistant/panel.css')
const workersCss = read('./renderer/assistant/workers.css')
const workspaceCss = read('./renderer/workspace/workspace.css')

function squash(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\s+/g, ' ')
}

function blockBody(css: string, selector: string): string {
  const squashed = squash(css)
  const pattern = new RegExp(
    `(?:^|[}])\\s*(${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})\\s*\\{`,
  )
  const match = pattern.exec(squashed)
  if (!match || match.index === undefined || match[1] === undefined) {
    throw new Error(`missing selector ${selector}`)
  }
  const from = match.index + match[0].length
  const end = squashed.indexOf('}', from)
  if (end < 0) throw new Error(`unclosed block for ${selector}`)
  return squashed.slice(from, end)
}

function hasDecl(body: string, property: string, value: string): boolean {
  return body.includes(`${property}: ${value}`)
}

describe('shell layout CSS contracts', () => {
  it('keeps the chat column scrollable inside a tiled pane', () => {
    const conversation = blockBody(panelCss, '.conversation')
    expect(hasDecl(conversation, 'min-height', '0')).toBe(true)
    expect(hasDecl(conversation, 'overflow', 'hidden')).toBe(true)

    const paneBody = blockBody(workspaceCss, '.workspace-pane-body')
    expect(hasDecl(paneBody, 'overflow', 'hidden')).toBe(true)

    const paneConversation = blockBody(workspaceCss, '.workspace-pane-body .conversation')
    expect(hasDecl(paneConversation, 'min-height', '0')).toBe(true)
  })

  it('marks macOS title bar control descendants as no-drag so the sidebar toggle receives clicks', () => {
    const squashed = squash(panelCss)
    expect(squashed).toContain(
      ".assistant[data-platform='darwin'] .titlebar button, .assistant[data-platform='darwin'] .titlebar button *, .assistant[data-platform='darwin'] .titlebar .context-chip, .assistant[data-platform='darwin'] .titlebar .context-chip * { -webkit-app-region: no-drag; }",
    )
    expect(squashed).toContain(
      ".assistant[data-platform='darwin'] .titlebar button .icon, .assistant[data-platform='darwin'] .titlebar .context-chip .icon { pointer-events: none; }",
    )
  })

  it('makes the whole bot chip one click target by keeping its children out of hit testing', () => {
    expect(squash(panelCss)).toContain(
      '.titlebar .context-chip.glass-chip > * { pointer-events: none; }',
    )
  })

  it('clips the workspace frame below the title bar only when the sidebar is collapsed', () => {
    const frame = blockBody(panelCss, '.assistant:not([data-popout])::before')
    const collapsedFrame = blockBody(
      panelCss,
      ".assistant[data-sidebar='collapsed']:not([data-popout])::before",
    )

    expect(
      hasDecl(
        frame,
        'border',
        'calc(var(--hairline) / 2) solid var(--border-tertiary-translucent)',
      ),
    ).toBe(true)
    expect(hasDecl(frame, 'clip-path', 'inset(0)')).toBe(true)
    expect(hasDecl(collapsedFrame, 'clip-path', 'inset(var(--size-topbar) 0 0)')).toBe(true)
  })

  it('keeps keyboard cues without outlining message bubbles or inline chat links', () => {
    const squashed = squash(panelCss)

    const messageFocus = blockBody(panelCss, '.message:focus')
    expect(hasDecl(messageFocus, 'outline', 'none')).toBe(true)
    expect(squashed).not.toContain('.message:focus-visible > .bubble')

    const attachmentFocusVisible = blockBody(
      panelCss,
      '.message:focus-visible > .message-images > .attachment-thumb',
    )
    expect(
      hasDecl(
        attachmentFocusVisible,
        'outline',
        'var(--hairline) solid var(--border-primary-translucent)',
      ),
    ).toBe(true)

    const linkFocusVisible = blockBody(panelCss, '.conversation-main .markdown a:focus-visible')
    expect(hasDecl(linkFocusVisible, 'outline', 'none')).toBe(true)
    expect(hasDecl(linkFocusVisible, 'text-decoration', 'underline')).toBe(true)

    expect(squashed).not.toMatch(/\.message:focus-visible\s*\{[^}]*outline:\s*(?!none)/)
    expect(squashed).not.toMatch(
      /\.message:focus-visible[^{]*\{\s*outline:\s*var\(--focus-ring-width\)\s+solid\s+var\(--accent-line\)/,
    )
    expect(squashed).not.toMatch(/\.message\[data-active\]\s*\{[^}]*outline:/)
  })

  it('paints no outline on a streaming reply and keeps bubble padding', () => {
    const breathe = blockBody(panelCss, '@keyframes breathe')
    expect(breathe).not.toMatch(/box-shadow|outline|border/)

    for (const selector of ['.bubble[data-streaming]']) {
      expect(blockBody(panelCss, selector)).not.toMatch(/box-shadow|outline|border/)
    }

    const assistant = blockBody(panelCss, ".message[data-role='assistant'] .bubble")
    expect(hasDecl(assistant, 'padding', 'var(--space-3) var(--space-4)')).toBe(true)
    const user = blockBody(panelCss, ".message[data-role='user'] .bubble")
    expect(hasDecl(user, 'padding', 'var(--space-2) var(--space-4)')).toBe(true)
  })

  it('draws no pane focus ring', () => {
    const squashed = squash(workspaceCss)

    expect(squashed).not.toMatch(
      /\.workspace-pane\[data-focused\]:focus-within\s*\{\s*outline:\s*var\(--focus-ring-width\)\s+solid\s+var\(--accent-line\)/,
    )

    expect(squashed).not.toMatch(
      /\.workspace-pane\[data-focused\]:focus-within\s*\{\s*outline:\s*var\(--hairline\)/,
    )

    expect(squashed).toContain('.workspace-popout .workspace-pane[data-focused]:focus-within')
    const popoutPane = blockBody(
      workspaceCss,
      [
        '.assistant[data-popout] .workspace-pane',
        '.assistant[data-popout] .workspace-pane[data-focused]:focus-within',
        '.workspace-popout .workspace-pane',
        '.workspace-popout .workspace-pane[data-focused]:focus-within',
      ].join(', '),
    )
    expect(hasDecl(popoutPane, 'outline', 'none')).toBe(true)
  })

  it('pads the agent bubble and draws no focus ring on the composer', () => {
    const agent = blockBody(panelCss, ".message[data-role='assistant'] .bubble")
    expect(hasDecl(agent, 'padding', 'var(--space-3) var(--space-4)')).toBe(true)
    expect(
      hasDecl(
        blockBody(panelCss, '.composer-bar:focus-within'),
        'box-shadow',
        'inset 0 0 0 var(--hairline) var(--border-primary-translucent)',
      ),
    ).toBe(false)
  })

  it('does not reserve a header band above the chat', () => {
    const squashed = squash(workspaceCss)
    expect(squashed).not.toContain(
      ".workspace[data-pane-count='1'] .workspace-pane[data-kind='chat']:not([data-popped-out]) > .pane-header",
    )
    expect(squashed).not.toContain(
      ".workspace[data-pane-count='1'] .workspace-pane[data-kind='chat']:not([data-popped-out]) > .workspace-pane-body .conversation-main",
    )
  })

  it('does not reserve workspace margin for an open right rail', () => {
    const squashed = squash(panelCss)
    expect(squashed).not.toContain(".assistant[data-rail='open'] .workspace { margin-right:")
    expect(squashed).not.toContain('.right-rail')
  })

  it("pads the sidebar scroller so the first bot's focus ring is not clipped in either layout", () => {
    const clearance = 'var(--focus-ring-clearance)'
    expect(blockBody(panelCss, '.sidebar-scroll')).toContain(
      `padding: max(var(--space-1), ${clearance}) `,
    )
    expect(blockBody(panelCss, ".assistant[data-sidebar='collapsed'] .sidebar-scroll")).toContain(
      `padding: max(var(--space-2), ${clearance}) `,
    )
  })

  it('floats a round scroll-to-bottom button over the thread without a strip', () => {
    const frame = blockBody(panelCss, '.thread-frame')
    expect(hasDecl(frame, 'position', 'relative')).toBe(true)
    expect(hasDecl(frame, 'display', 'flex')).toBe(true)
    expect(hasDecl(frame, 'flex-direction', 'column')).toBe(true)

    const scroller = blockBody(panelCss, '.thread-scroll')
    expect(hasDecl(scroller, 'flex', '1')).toBe(true)
    expect(hasDecl(scroller, 'min-height', '0')).toBe(true)
    expect(hasDecl(scroller, 'overflow-y', 'auto')).toBe(true)

    const bar = blockBody(panelCss, '.scroll-to-bottom-bar')
    expect(hasDecl(bar, 'position', 'absolute')).toBe(true)
    expect(bar).not.toMatch(/background/)
    expect(bar).not.toMatch(/flex-shrink/)
    expect(bar).not.toMatch(/padding/)

    const button = blockBody(panelCss, '.scroll-to-bottom')
    expect(hasDecl(button, 'width', 'var(--size-control)')).toBe(true)
    expect(hasDecl(button, 'height', 'var(--size-control)')).toBe(true)
    expect(hasDecl(button, 'padding', '0')).toBe(true)
    expect(hasDecl(button, 'border-radius', 'var(--radius-full)')).toBe(true)
    expect(button).not.toMatch(/position:\s*(?:absolute|fixed)/)
    expect(() => blockBody(panelCss, '.scroll-to-bottom[data-count]')).toThrow(/missing selector/)

    const badge = blockBody(panelCss, '.scroll-to-bottom-count')
    expect(hasDecl(badge, 'position', 'absolute')).toBe(true)
    expect(badge).not.toMatch(/white-space:\s*nowrap/)
  })

  it('keeps the tab list visible and prevents merged terminal actions from collapsing it to zero width', () => {
    const strip = blockBody(workspaceCss, '.workspace-tab-strip')
    expect(hasDecl(strip, 'min-width', '0')).toBe(true)
    expect(hasDecl(strip, 'overflow', 'hidden')).toBe(true)

    const list = blockBody(workspaceCss, '.workspace-tab-list')
    expect(list).toMatch(/min-width:\s*min\(/)

    const actions = blockBody(workspaceCss, '.workspace-tab-actions')
    expect(actions).not.toContain('flex: 1 0 auto')
    expect(hasDecl(actions, 'overflow', 'hidden')).toBe(true)
  })

  it('caps each tab button with a definite length so a long title cannot widen the list', () => {
    const button = blockBody(workspaceCss, '.workspace-tab-button')
    expect(button).toMatch(
      /max-width:\s*calc\(var\(--tab-max-width\) - var\(--size-badge\) - var\(--space-1\) - var\(--space-0\)\)/,
    )
    expect(button).not.toMatch(/max-width:[^;]*%/)

    const tab = blockBody(workspaceCss, '.workspace-tab')
    expect(tab).toMatch(/max-width:\s*min\(var\(--tab-max-width\),\s*100%\)/)
  })

  it('uses solid semantic surface tokens on chat, Workers dock, Worker pane, and Worker row states', () => {
    expect(hasDecl(blockBody(panelCss, '.conversation'), 'background', 'var(--bg-pane)')).toBe(true)
    expect(hasDecl(blockBody(panelCss, '.worker-pane'), 'background', 'var(--bg-pane)')).toBe(true)
    expect(hasDecl(blockBody(panelCss, '.composer-bar'), 'background', 'var(--bg-elevated)')).toBe(
      true,
    )
    expect(hasDecl(blockBody(workersCss, '.worker-dock'), 'background', 'var(--bg-chrome)')).toBe(
      true,
    )
    expect(
      hasDecl(blockBody(workersCss, '.worker-pane-bar'), 'background', 'var(--bg-chrome)'),
    ).toBe(true)
    expect(
      hasDecl(blockBody(workersCss, '.worker-row:hover'), 'background', 'var(--bg-hover)'),
    ).toBe(true)
    expect(
      hasDecl(
        blockBody(workersCss, ".worker-row[aria-current='true']"),
        'background',
        'var(--bg-secondary)',
      ),
    ).toBe(true)
    expect(
      hasDecl(blockBody(workersCss, '.worker-pane-composer .composer'), 'max-width', 'none'),
    ).toBe(true)
  })

  it('caps the Worker dock at three rows and hides scrollbar arrow buttons', () => {
    const list = blockBody(workersCss, '.worker-dock .worker-list')
    expect(hasDecl(list, 'max-height', 'calc(var(--size-control) * 7)')).toBe(true)
    expect(hasDecl(list, 'overflow', 'auto')).toBe(true)
    const squashed = squash(workersCss)
    expect(squashed).toContain('@supports selector(::-webkit-scrollbar)')
    expect(squashed).toContain(
      '.worker-dock .worker-list::-webkit-scrollbar-button { display: none; width: 0; height: 0; }',
    )
    expect(squashed).toContain('scrollbar-width: auto')
  })

  it('uses solid elevated surfaces on cards and banners and sidebar-matched hover/selected rows everywhere', () => {
    for (const selector of [
      '.connection-banner',
      '.artifact-card',
      '.place-card',
      '.briefing-card',
      '.connect-card',
      '.rail-card',
      '.library-row',
      '.briefing-schedule-card',
      '.settings-card',
      '.memory-file',
    ]) {
      expect(
        hasDecl(blockBody(panelCss, selector), 'background', 'var(--bg-elevated)'),
        selector,
      ).toBe(true)
    }

    for (const selector of [
      '.menu-item[data-highlighted]',
      ".menu-item[aria-current='true']",
      ".mention-option[aria-selected='true'], .mention-option[data-highlighted]",
      ".palette-row[aria-selected='true']",
      ".modal-nav-item[data-state='active']",
    ]) {
      expect(
        hasDecl(blockBody(panelCss, selector), 'background', 'var(--bg-hover)'),
        selector,
      ).toBe(true)
    }

    expect(
      hasDecl(
        blockBody(workspaceCss, '.workspace-tab[data-active]'),
        'background',
        'var(--bg-hover)',
      ),
    ).toBe(true)
    expect(
      hasDecl(
        blockBody(workspaceCss, '.workspace-layout-notice'),
        'background',
        'var(--bg-elevated)',
      ),
    ).toBe(true)
  })
})
