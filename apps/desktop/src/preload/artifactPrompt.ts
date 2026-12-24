import { contextBridge, ipcRenderer } from 'electron'
import {
  ARTIFACT_PROMPT_CHANNEL,
  ARTIFACT_PROMPT_GLOBALS,
  artifactPromptBridge,
  artifactPromptError,
  createArtifactPromptApi,
  noteUserGesture,
} from '../shared/artifactPrompt'

type GestureEvent = { isTrusted: boolean }

type GestureTarget = {
  addEventListener(type: string, listener: (event: GestureEvent) => void, capture: boolean): void
}

let promptSeq = 0

function nextPromptId(): string {
  promptSeq += 1
  return `p${promptSeq}`
}

function postPrompt(text: string): Promise<void> {
  const id = nextPromptId()
  return new Promise((resolve, reject) => {
    let settled = false
    const finish = (error?: Error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      ipcRenderer.removeListener(ARTIFACT_PROMPT_CHANNEL, onReply)
      if (error) reject(error)
      else resolve()
    }
    const timer = setTimeout(() => {
      finish(new Error('This page could not reach its conversation.'))
    }, 5_000)
    const onReply = (_event: unknown, reply: unknown) => {
      if (!reply || typeof reply !== 'object') return
      const body = reply as { id?: unknown; ok?: unknown; error?: unknown }
      if (body.id !== id) return
      if (body.ok === true) finish()
      else {
        finish(
          new Error(
            typeof body.error === 'string' ? body.error : artifactPromptError('conversation'),
          ),
        )
      }
    }
    ipcRenderer.on(ARTIFACT_PROMPT_CHANNEL, onReply)
    ipcRenderer.sendToHost(ARTIFACT_PROMPT_CHANNEL, { id, text })
  })
}

function listenGesture(onGesture: () => void): void {
  const target = globalThis as unknown as GestureTarget
  if (typeof target.addEventListener !== 'function') return
  const mark = (event: GestureEvent) => {
    noteUserGesture(event, onGesture)
  }
  target.addEventListener('click', mark, true)
  target.addEventListener('keydown', mark, true)
}

const api = createArtifactPromptApi({
  now: () => Date.now(),
  post: postPrompt,
  listenGesture,
})

for (const name of ARTIFACT_PROMPT_GLOBALS)
  contextBridge.exposeInMainWorld(name, artifactPromptBridge(api))
