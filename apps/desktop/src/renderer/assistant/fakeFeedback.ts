import type { FeedbackApi, FeedbackLog } from '../../shared/feedback'

const FAKE_LOGS: readonly FeedbackLog[] = [
  {
    name: 'main.log',
    text: [
      '2026-12-10T09:12:03.120Z INFO  [app] start Classify 20261207.1.0 build fake on darwin-arm64, Electron 45.6.1',
      '2026-12-10T09:12:03.402Z INFO  [app] window shown 412 ms after launch',
      '2026-12-10T09:12:04.481Z INFO  [classify-server] connected to wss://classify.example.com',
      '2026-12-10T09:14:27.010Z INFO  [updater] enabled',
      '2026-12-10T09:18:40.002Z WARN  [renderer] ResizeObserver loop completed with undelivered notifications. (index-fake.js:1)',
      '2026-12-10T09:20:11.905Z WARN  [classify-server] reconnecting after 1006 from <host>',
      '2026-12-10T09:20:13.377Z INFO  [classify-server] connected to wss://classify.example.com',
      '2026-12-10T09:22:31.118Z INFO  [pane-windows] restored 0 pop-out windows',
      '2026-12-10T09:24:52.640Z ERROR [renderer] Failed to load the terminal font from ~/Library/Fonts (index-fake.js:1)',
      '2026-12-10T09:25:02.004Z WARN  [classify-server] send to <email> failed: token=<redacted>',
    ].join('\n'),
  },
  {
    name: 'daemon.log',
    text: [
      '[2026-12-10 09:12:01] daemon ready on 127.0.0.1:8787',
      '[2026-12-10 09:12:04] device test-box joined',
      '[2026-12-10 09:20:11] socket closed by test-box (1006)',
      '[2026-12-10 09:20:13] device test-box joined',
    ].join('\n'),
  },
]

function fakeScreenshot(): string | null {
  const canvas = document.createElement('canvas')
  canvas.width = 480
  canvas.height = 300
  const context = canvas.getContext('2d')
  if (!context) return null
  const rect = (color: string, x: number, y: number, width: number, height: number) => {
    context.fillStyle = color
    context.fillRect(x, y, width, height)
  }
  rect('#161618', 0, 0, 480, 300)
  rect('#202023', 0, 0, 120, 300)
  rect('#1b1b1e', 120, 0, 360, 28)
  for (const [index, width] of [70, 54, 62, 48].entries())
    rect('#3a3a3f', 16, 44 + index * 24, width, 10)
  rect('#2c2c31', 140, 52, 220, 34)
  rect('#38bdf8', 300, 104, 160, 28)
  rect('#2c2c31', 140, 148, 260, 46)
  rect('#26262a', 140, 252, 320, 32)
  return canvas.toDataURL('image/png')
}

export function createFakeFeedbackApi(): FeedbackApi {
  return {
    prepare: async () => ({
      id: 'fake-feedback',
      versions: {
        app: '20261207.1.0',
        build: 'fake',
        platform: 'darwin-arm64',
        server: '20261207.1.0',
      },
      logs: FAKE_LOGS,
      screenshot: fakeScreenshot(),
    }),
    send: async () => ({
      ok: true,
      folder: '/Users/test-person/Downloads/Classify feedback 2026-12-10 09.30.05',
    }),
  }
}
