import type { WorkerView } from '@chaeyn/classify-jobs'
import { isLiveWorker } from './workerView'

export type WorkerStopButton = 'hidden' | 'stop' | 'stopping'

export function workerStopButton(
  worker: WorkerView,
  { canControl, stopRequestedFor }: { canControl: boolean; stopRequestedFor: string | null },
): WorkerStopButton {
  if (!canControl || !worker.capabilities.includes('stop') || !isLiveWorker(worker)) {
    return 'hidden'
  }
  return worker.stopRequested || stopRequestedFor === worker.startedAt ? 'stopping' : 'stop'
}
