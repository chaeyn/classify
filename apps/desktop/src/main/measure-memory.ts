import { app, type App, type BrowserWindow, type IpcMain, session } from 'electron'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { createLeanPaneReferenceLayout } from '../shared/lean-pane-layout'
import { DISABLE_PANE_LEAN_FLAG } from '../shared/pane-activity'
import { registerBrowser } from './browser'
import { registerPaneWindowsIpc, type PaneWindowManager } from './pane-windows'
import { registerWorkspaceLayoutIpc } from './workspace-layout/ipc'
import type { WorkspaceLayoutStore } from './workspace-layout/store'

type MemoryBucket = { count: number; workingSetKb: number }

function summarizeAppMemory(electronApp: App = app): {
  totalWorkingSetMb: number
  byType: Record<string, MemoryBucket>
  cpuPercent: number
} {
  const byType: Record<string, MemoryBucket> = {}
  let totalKb = 0
  let cpuPercent = 0
  for (const metric of electronApp.getAppMetrics()) {
    const kb = metric.memory?.workingSetSize ?? 0
    totalKb += kb
    cpuPercent += metric.cpu?.percentCPUUsage ?? 0
    const bucket = byType[metric.type] ?? { count: 0, workingSetKb: 0 }
    bucket.count += 1
    bucket.workingSetKb += kb
    byType[metric.type] = bucket
  }
  return {
    totalWorkingSetMb: Math.round((totalKb / 1024) * 10) / 10,
    byType,
    cpuPercent: Math.round(cpuPercent * 10) / 10,
  }
}

type MeasureMemoryOptions = {
  readonly ipc: IpcMain
  readonly active: boolean
  readonly panes: boolean
  readonly panesLean?: boolean
  readonly userData: string
  readonly createMainWindow: () => Promise<void>
  readonly getMainWindow: () => BrowserWindow | null
  readonly layoutStore: () => WorkspaceLayoutStore
  readonly paneWindows: () => PaneWindowManager
}

export async function runMeasureMemory(options: MeasureMemoryOptions): Promise<void> {
  app.dock?.hide()
  session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) =>
    callback(false),
  )

  if (options.panes) {
    const layoutPath = join(options.userData, 'workspace-layout.json')
    await mkdir(dirname(layoutPath), { recursive: true })
    await writeFile(layoutPath, `${JSON.stringify(createLeanPaneReferenceLayout(), null, 2)}\n`)
  }

  const stopLayout = registerWorkspaceLayoutIpc({
    ipc: options.ipc,
    store: options.layoutStore(),
    getWindow: options.getMainWindow,
  })
  const stopPanes = registerPaneWindowsIpc({
    ipc: options.ipc,
    manager: options.paneWindows(),
    getMainWindow: options.getMainWindow,
  })
  const stopBrowser = registerBrowser({
    userData: options.userData,
    getWindow: options.getMainWindow,
  })

  await options.createMainWindow()
  const window = options.getMainWindow()
  if (!window) {
    process.stdout.write('measure-memory: no window\n')
    app.exit(2)
    return
  }
  await new Promise<void>((resolve) => {
    if (window.webContents.isLoading()) window.webContents.once('did-finish-load', () => resolve())
    else resolve()
  })
  await sleep(2500)

  if (options.active && !options.panes) {
    await window.webContents.executeJavaScript(
      `window.dispatchEvent(new Event('classify:measure-memory-active'))`,
    )
    await sleep(2500)
  }

  if (options.panes) {
    if (options.panesLean === undefined) {
      const before = await samplePanes(window, false)
      const after = await samplePanes(window, true)
      process.stdout.write(
        `${JSON.stringify({
          mode: 'panes',
          reference: 'chat+6 terminal/run+2 browser+1 pop-out',
          before,
          after,
        })}\n`,
      )
    } else {
      const sample = await samplePanes(window, options.panesLean)
      process.stdout.write(
        `${JSON.stringify({
          mode: 'panes',
          lean: options.panesLean,
          reference: 'chat+6 terminal/run+2 browser+1 pop-out',
          ...sample,
        })}\n`,
      )
    }
  } else {
    const sample = summarizeAppMemory()
    process.stdout.write(
      `${JSON.stringify({
        mode: options.active ? 'active' : 'idle',
        ...sample,
      })}\n`,
    )
  }

  stopLayout()
  stopPanes()
  stopBrowser()
  app.exit(0)
}

async function samplePanes(window: BrowserWindow, leanEnabled: boolean) {
  await window.webContents.executeJavaScript(
    `(() => {
      window[${JSON.stringify(DISABLE_PANE_LEAN_FLAG)}] = ${leanEnabled ? 'false' : 'true'};
      return window.dispatchEvent(new CustomEvent('classify:measure-memory-panes', {
        detail: { lean: ${leanEnabled ? 'true' : 'false'} }
      }));
    })()`,
  )
  await sleep(1200)
  const during = summarizeAppMemory()
  await sleep(3000)
  const idle = summarizeAppMemory()
  const fixture = await window.webContents.executeJavaScript(
    `window.__CLASSIFY_MEASURE_PANES__ ?? null`,
  )
  return {
    duringBurst: during,
    afterBurstIdle: idle,
    totalWorkingSetMb: idle.totalWorkingSetMb,
    byType: idle.byType,
    cpuPercent: Math.max(during.cpuPercent, idle.cpuPercent),
    fixture,
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}
