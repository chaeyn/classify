import { Ghostty, Terminal } from 'ghostty-web'
import {
  DISABLE_PANE_LEAN_FLAG,
  TERMINAL_SCROLLBACK_LINES,
  type PaneActivity,
} from '../../../shared/pane-activity'
import { acquireGuest, destroyGuest } from '../../browser/guestRegistry'
import { TerminalWriteGate } from './writeGate'

const HOST_ID = 'classify-measure-panes-host'
const BROWSER_IDS = ['measure-browser-1', 'measure-browser-2'] as const

export async function runMeasurePanesFixture(lean: boolean): Promise<void> {
  ;(window as unknown as Record<string, boolean>)[DISABLE_PANE_LEAN_FLAG] = !lean

  document.getElementById(HOST_ID)?.remove()
  for (const id of BROWSER_IDS) destroyGuest(id)

  const root = document.createElement('div')
  root.id = HOST_ID
  root.style.cssText =
    'position:fixed;inset:0;z-index:9999;display:flex;flex-wrap:wrap;gap:4px;background:#111'
  document.body.appendChild(root)

  const ghostty = await Ghostty.load()
  const gates: TerminalWriteGate[] = []
  const cleanups: Array<() => void> = []
  let terminalWrites = 0

  for (let i = 0; i < 6; i++) {
    const activity: PaneActivity = !lean ? 'foreground' : i === 0 ? 'foreground' : 'suspended'
    const host = document.createElement('div')
    host.style.cssText =
      activity === 'suspended'
        ? 'width:0;height:0;overflow:hidden;visibility:hidden'
        : 'width:280px;height:160px'
    root.appendChild(host)
    const term = new Terminal({
      scrollback: TERMINAL_SCROLLBACK_LINES[activity],
      cursorBlink: activity === 'foreground',
      ghostty,
    })
    term.open(host)
    const gate = new TerminalWriteGate({
      write: (data) => {
        terminalWrites += 1
        term.write(data)
      },
      resync: () => undefined,
    })
    gate.setActivity(activity)
    gates.push(gate)
    cleanups.push(() => {
      gate.dispose()
      term.dispose()
    })
  }

  for (const id of BROWSER_IDS) {
    const slot = document.createElement('div')
    slot.style.cssText = lean ? 'width:0;height:0;overflow:hidden' : 'width:200px;height:120px'
    root.appendChild(slot)
    const guest = acquireGuest(id)
    slot.appendChild(guest)
    try {
      guest.src = 'about:blank'
    } catch {} // oxlint-disable-line no-empty
  }

  const burst = 'line of output from a busy agent run\r\n'.repeat(20)
  const end = performance.now() + 2500
  let pushes = 0
  while (performance.now() < end) {
    for (const gate of gates) {
      gate.push(burst)
      pushes += 1
    }
    await new Promise((resolve) => setTimeout(resolve, 16))
  }

  ;(window as unknown as { __CLASSIFY_MEASURE_PANES__?: unknown }).__CLASSIFY_MEASURE_PANES__ = {
    lean,
    pushes,
    terminalWrites,
  }

  void cleanups
}
