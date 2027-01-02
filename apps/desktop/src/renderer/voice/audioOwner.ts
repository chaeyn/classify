type Listener = () => void

const stoppers = new Set<() => void>()
let callActive = false
const listeners = new Set<Listener>()

export function registerAudioStopper(stop: () => void): () => void {
  stoppers.add(stop)
  return () => {
    stoppers.delete(stop)
  }
}

export function claimCallAudio(): void {
  for (const stop of [...stoppers]) stop()
  setCallAudioActive(true)
}

export function releaseCallAudio(): void {
  setCallAudioActive(false)
}

export function setCallAudioActive(active: boolean): void {
  if (callActive === active) return
  callActive = active
  for (const listener of listeners) listener()
}

export function callAudioActive(): boolean {
  return callActive
}

export function subscribeCallAudio(listener: Listener): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
