import {
  placeStages,
  type PlaceEvent,
  type PlaceOutcome,
  type SetupPlaceApi,
} from '../../shared/setup'
import { isFake } from './demoMode'

export type FakePlaceMode = 'connected' | 'checking' | 'fail'

const FAIL_REASON =
  'Classify Server needs Node 24 or newer; /usr/bin/node is 20.11.1. Upgrade Node and re-run.'

const LINES = {
  check: 'Linux, Node 24.1.0, tmux 3.4.',
  install: 'classify install: done (server)',
  start: 'Waiting for Classify Server to answer…',
  connect: 'Pairing this app…',
} as const

function fakePlaceMode(query: URLSearchParams): FakePlaceMode {
  const mode = query.get('fakePlace')
  return mode === 'checking' || mode === 'fail' ? mode : 'connected'
}

export function createFakePlace(mode: FakePlaceMode): SetupPlaceApi {
  const listeners = new Set<(event: PlaceEvent) => void>()
  const emit = (event: PlaceEvent) => {
    for (const listener of listeners) listener(event)
  }
  let cancel: (() => void) | null = null
  return {
    placeHosts: async () => ['test-box', 'other-box'],
    placeServer: (place, from) =>
      new Promise<PlaceOutcome>((resolve) => {
        cancel = () => resolve({ kind: 'cancelled' })
        const stages = placeStages(place)
        for (const stage of stages.slice(Math.max(0, stages.indexOf(from)))) {
          emit({ kind: 'stage', stage })
          if (mode === 'checking') {
            emit({ kind: 'line', stage, line: 'Checking test-box…' })
            return
          }
          if (mode === 'fail' && stage === 'install') {
            resolve({ kind: 'failed', stage, reason: FAIL_REASON })
            return
          }
          emit({ kind: 'line', stage, line: LINES[stage] })
          if (stage === 'check' && place.kind === 'ssh') {
            emit({
              kind: 'note',
              text: `Classify Server on ${place.host} stops when you sign out of it. To keep it running, run there: sudo loginctl enable-linger $USER`,
            })
          }
        }
        resolve({ kind: 'connected' })
      }),
    cancelPlace: async () => {
      cancel?.()
      cancel = null
    },
    onPlaceEvent: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
}

export function resolvePlaceApi(): SetupPlaceApi | null {
  const query = new URLSearchParams(window.location.search)
  if (isFake(query.get('fake'))) return createFakePlace(fakePlaceMode(query))
  return window.classify?.setup ?? null
}
