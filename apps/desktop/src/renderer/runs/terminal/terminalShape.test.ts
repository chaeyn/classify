import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { CanvasRenderer, SelectionManager, Terminal } from 'ghostty-web'
import type { Ghostty } from 'ghostty-web'
import { describe, expect, it } from 'vitest'

const root = dirname(createRequire(import.meta.url).resolve('ghostty-web'))
const pkg = JSON.parse(readFileSync(join(root, '..', 'package.json'), 'utf8')) as {
  version: string
}
const source = readFileSync(join(root, 'ghostty-web.js'), 'utf8')
const types = readFileSync(join(root, 'index.d.ts'), 'utf8')

describe('ghostty-web shape used by terminalFrames', () => {
  it('pins ghostty-web 0.4.0', () => {
    expect(pkg.version).toBe('0.4.0')
  })

  it('keeps the private fields and methods the frame scheduler overrides', () => {
    const terminal = new Terminal({ ghostty: {} as Ghostty })
    for (const key of [
      'isOpen',
      'isDisposed',
      'options',
      'viewportY',
      'lastCursorY',
      'scrollbarOpacity',
      'cursorMoveEmitter',
      'scrollEmitter',
      'selectionChangeEmitter',
      'onScroll',
      'onResize',
      'onSelectionChange',
    ]) {
      expect(Object.hasOwn(terminal, key)).toBe(true)
    }
    for (const key of ['startRenderLoop', 'write', 'clear', 'reset', 'resize', 'smoothScrollTo']) {
      expect(typeof (Terminal.prototype as unknown as Record<string, unknown>)[key]).toBe(
        'function',
      )
    }
    expect(typeof Terminal.prototype.open).toBe('function')
    expect(typeof CanvasRenderer.prototype.render).toBe('function')
    expect(
      typeof (SelectionManager.prototype as unknown as Record<string, unknown>)['requestRender'],
    ).toBe('function')
  })

  it('keeps the fields assigned during open and the loop internals', () => {
    for (const declaration of [
      'renderer?: CanvasRenderer;',
      'wasmTerm?: GhosttyTerminal;',
      'private selectionManager?;',
      'private animationFrameId?;',
      'private cursorMoveEmitter;',
      'private scrollEmitter;',
      'private isOpen;',
      'private isDisposed;',
      'private cursorVisible;',
      'private hoveredHyperlinkId;',
      'private hoveredLinkRange;',
      'private requestRender;',
    ]) {
      expect(types).toContain(declaration)
    }
    const loop = (Terminal.prototype as unknown as Record<string, unknown>)['startRenderLoop']
    expect(typeof loop).toBe('function')
    expect(source).toContain('startRenderLoop()')
    expect(source).toContain('this.cursorVisible = !this.cursorVisible')
    expect(source).toContain('this.cursorMoveEmitter.fire()')
    expect(source).toContain('this.animationFrameId = requestAnimationFrame')
    expect(source).toContain(
      'this.renderer.render(this.wasmTerm, !1, this.viewportY, this, this.scrollbarOpacity)',
    )
    expect(source).toContain('requestRender() {')
  })
})
