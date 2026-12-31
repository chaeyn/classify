import {
  ELICITATION_ACTIONS,
  isPlainObject,
  type ElicitationAction,
} from '@chaeyn/classify-protocol'
import { ipcMain, type BrowserWindow } from 'electron'
import {
  ELICITATIONS_CHANNELS,
  type ElicitationAnswerResult,
  type ElicitationsSnapshot,
} from '../../shared/elicitations'
import {
  createServerElicitationsService,
  type ServerElicitationsSource,
} from '../server/elicitations'

export function startElicitations(
  mainWindow: () => BrowserWindow | null,
  source: ServerElicitationsSource,
  sessionKeyOf?: (conversationId: string) => string | null,
): () => void {
  const service = createServerElicitationsService({
    source,
    sessionKeyOf,
    log: (message) => console.error(`elicitations: ${message}`),
  })
  const snapshot = (): ElicitationsSnapshot => {
    const { state, pending, resolved } = service.snapshot()
    return { state, pending, resolved }
  }
  const publish = () => {
    mainWindow()?.webContents.send(ELICITATIONS_CHANNELS.changed, snapshot())
  }
  const offChange = service.onChange(publish)
  publish()

  ipcMain.handle(ELICITATIONS_CHANNELS.snapshot, snapshot)
  ipcMain.handle(
    ELICITATIONS_CHANNELS.answer,
    (event, id: unknown, action: unknown, content: unknown): Promise<ElicitationAnswerResult> => {
      if (event.sender !== mainWindow()?.webContents) {
        return Promise.resolve({ ok: false, reason: 'failed', message: 'Unknown sender.' })
      }
      if (
        typeof id !== 'string' ||
        !ELICITATION_ACTIONS.includes(action as ElicitationAction) ||
        (content !== undefined && !isPlainObject(content))
      ) {
        return Promise.resolve({ ok: false, reason: 'failed', message: 'Unknown answer.' })
      }
      return service.answer(id, action as ElicitationAction, content)
    },
  )

  return () => {
    offChange()
    service.stop()
    ipcMain.removeHandler(ELICITATIONS_CHANNELS.snapshot)
    ipcMain.removeHandler(ELICITATIONS_CHANNELS.answer)
  }
}
