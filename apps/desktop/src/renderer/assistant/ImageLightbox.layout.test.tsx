// @vitest-environment jsdom
import { spawnSync, type SpawnSyncReturns } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import type { PreviewImage } from './attachmentModel'
import { ImageLightbox } from './ImageLightbox'
import { UiProvider } from './ui'

const here = dirname(fileURLToPath(import.meta.url))
const desktopRoot = join(here, '../../..')
const nodeRequire = createRequire(join(desktopRoot, 'package.json'))

const WINDOWS = [
  { id: 'min', width: 640, height: 400 },
  { id: 'laptop', width: 1280, height: 800 },
  { id: 'wide', width: 1920, height: 1080 },
] as const

const SHAPES = [
  { id: 'landscape', width: 2400, height: 1600 },
  { id: 'screenshot', width: 1200, height: 3200 },
  { id: 'banner', width: 3200, height: 600 },
  { id: 'small', width: 300, height: 200 },
] as const

const CONTROLS = ['.lightbox-nav-prev', '.lightbox-nav-next', '.lightbox-count', '.lightbox-close']

type Box = { left: number; top: number; right: number; bottom: number }
type Probe = {
  window: string
  shape: string
  viewport: { width: number; height: number }
  image: Box
  controls: Record<string, Box | null>
}

function electronBinary(): string {
  const resolved: unknown = nodeRequire('electron')
  if (typeof resolved !== 'string' || resolved.length === 0) {
    throw new Error('electron did not resolve to a binary path')
  }
  return resolved
}

function missingElectronLibraries(binary: string): string | null {
  if (process.platform !== 'linux') return null
  const result = spawnSync('ldd', [binary], { encoding: 'utf8' })
  const missing = `${result.stdout ?? ''}\n${result.stderr ?? ''}`
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.includes('not found'))
  return missing.length === 0 ? null : missing.join('; ')
}

const electronLibraries = missingElectronLibraries(electronBinary())

function photo(name: string): PreviewImage {
  return {
    src: `data:image/png;base64,${name}`,
    name: `${name}.png`,
    size: 1000,
    mimeType: 'image/png',
    alt: name,
    localPath: null,
    openUrl: null,
  }
}

afterEach(() => {
  cleanup()
})

function viewerHtml(): string {
  render(
    <UiProvider container={null}>
      <ImageLightbox
        images={[photo('aaaa'), photo('bbbb'), photo('cccc')]}
        index={1}
        open
        onOpenChange={() => undefined}
        onIndexChange={() => undefined}
      />
    </UiProvider>,
  )
  return document.body.innerHTML
}

function fixtureHtml(viewer: string): string {
  const href = (path: string) => pathToFileURL(path).href
  return `<!doctype html>
<meta charset="utf-8">
<link rel="stylesheet" href="${href(join(here, 'fonts.css'))}">
<link rel="stylesheet" href="${href(join(here, 'tokens.css'))}">
<link rel="stylesheet" href="${href(join(here, '../src/styles.css'))}">
<link rel="stylesheet" href="${href(join(here, 'panel.css'))}">
<style>
  html, body { height: 100%; margin: 0; }
  body { overflow: hidden; }
  *, *::before, *::after { animation: none !important; transition: none !important; }
</style>
<div class="assistant" id="root" style="width:100%;height:100%">${viewer}</div>
<script>
  const shapes = ${JSON.stringify(SHAPES)}
  const boxOf = (el) => {
    if (!el) return null
    const r = el.getBoundingClientRect()
    return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }
  }
  const svg = (w, h) =>
    'data:image/svg+xml,' +
    encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="' + w + '" height="' + h + '"><rect width="100%" height="100%" fill="#888"/></svg>')
  window.measure = async () => {
    const img = document.querySelector('.lightbox-image')
    const out = []
    for (const shape of shapes) {
      img.src = svg(shape.width, shape.height)
      await img.decode()
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      const controls = {}
      const viewport = { width: innerWidth, height: innerHeight }
      for (const selector of ${JSON.stringify(CONTROLS)}) controls[selector] = boxOf(document.querySelector(selector))
      out.push({ shape: shape.id, viewport, image: boxOf(img), controls })
    }
    return out
  }
</script>`
}

function spawnDetail(result: SpawnSyncReturns<string>): string {
  return [
    `status: ${result.status === null ? 'null' : String(result.status)}`,
    `signal: ${result.signal ?? 'none'}`,
    `error: ${result.error ? result.error.message : 'none'}`,
    `stderr: ${result.stderr || '(empty)'}`,
    `stdout: ${result.stdout || '(empty)'}`,
  ].join('\n')
}

function measureViewer(): Probe[] {
  const dir = mkdtempSync(join(tmpdir(), 'classify-lightbox-layout-'))
  const htmlPath = join(dir, 'fixture.html')
  const scriptPath = join(dir, 'measure.cjs')
  writeFileSync(htmlPath, fixtureHtml(viewerHtml()))
  writeFileSync(
    scriptPath,
    `const { app, BrowserWindow } = require('electron')
app.disableHardwareAcceleration()
app.on('window-all-closed', () => undefined)
app.whenReady().then(async () => {
  try {
    const rows = []
    for (const size of ${JSON.stringify(WINDOWS)}) {
      const win = new BrowserWindow({ show: false, webPreferences: { offscreen: true } })
      await win.loadFile(process.env.LIGHTBOX_HTML)
      const view = { width: size.width, height: size.height }
      win.webContents.enableDeviceEmulation({
        screenPosition: 'desktop',
        screenSize: view,
        viewPosition: { x: 0, y: 0 },
        viewSize: view,
        deviceScaleFactor: 1,
        scale: 1,
      })
      const probes = await win.webContents.executeJavaScript('measure()')
      for (const probe of probes) rows.push({ window: size.id, ...probe })
      win.destroy()
    }
    process.stdout.write('LIGHTBOX_LAYOUT ' + JSON.stringify(rows) + '\\n')
    app.exit(0)
  } catch (error) {
    process.stderr.write(String(error) + '\\n')
    app.exit(1)
  }
})
`,
  )
  const result = spawnSync(
    electronBinary(),
    [
      '--no-sandbox',
      '--disable-gpu',
      '--disable-dev-shm-usage',
      '--ozone-platform=headless',
      scriptPath,
    ],
    { env: { ...process.env, LIGHTBOX_HTML: htmlPath }, encoding: 'utf8', timeout: 90_000 },
  )
  rmSync(dir, { recursive: true, force: true })
  if (result.status !== 0) throw new Error(`lightbox layout render failed\n${spawnDetail(result)}`)
  const line = result.stdout.split('\n').find((entry) => entry.startsWith('LIGHTBOX_LAYOUT '))
  if (!line) throw new Error(`lightbox layout render returned no rows\n${spawnDetail(result)}`)
  return JSON.parse(line.slice('LIGHTBOX_LAYOUT '.length)) as Probe[]
}

function overlaps(a: Box, b: Box): boolean {
  return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom
}

describe('image viewer layout', () => {
  it.skipIf(electronLibraries !== null)(
    'keeps previous, next, position, and close outside the image at every window size',
    () => {
      const rows = measureViewer()
      expect(rows).toHaveLength(WINDOWS.length * SHAPES.length)
      for (const row of rows) {
        const where = `${row.window} ${row.shape}: ${JSON.stringify(row)}`
        const size = WINDOWS.find((entry) => entry.id === row.window)
        expect(row.viewport, where).toEqual({ width: size?.width, height: size?.height })
        expect(row.image.right - row.image.left, where).toBeGreaterThan(100)
        expect(row.image.bottom - row.image.top, where).toBeGreaterThan(40)
        for (const selector of CONTROLS) {
          const box = row.controls[selector]
          expect(box, `${selector} missing in ${where}`).not.toBeNull()
          if (!box) continue
          expect(overlaps(box, row.image), `${selector} covers the image in ${where}`).toBe(false)
          expect(box.left >= 0 && box.top >= 0, `${selector} off screen in ${where}`).toBe(true)
          expect(box.right <= row.viewport.width, `${selector} off screen in ${where}`).toBe(true)
          expect(box.bottom <= row.viewport.height, `${selector} off screen in ${where}`).toBe(true)
        }
      }
    },
    120_000,
  )
})
