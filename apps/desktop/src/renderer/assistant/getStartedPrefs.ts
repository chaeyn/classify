import { useEffect, useState } from 'react'
import {
  closedGetStarted,
  GET_STARTED_OPEN,
  type GetStartedOutcome,
  type GetStartedPrefs,
} from '../../shared/get-started'
import { isFake } from './demoMode'

interface GetStartedApi {
  get(): Promise<GetStartedPrefs>
  close(outcome: GetStartedOutcome): Promise<GetStartedPrefs>
  reopen(): Promise<GetStartedPrefs>
}

type Listener = (prefs: GetStartedPrefs) => void

const listeners = new Set<Listener>()

function publish(prefs: GetStartedPrefs): GetStartedPrefs {
  for (const listener of listeners) listener(prefs)
  return prefs
}

function createFakeGetStarted(open: boolean): GetStartedApi {
  let prefs = open ? GET_STARTED_OPEN : closedGetStarted('completed', 1)
  return {
    get: async () => prefs,
    close: async (outcome) => {
      if (prefs.closedAt === null) prefs = closedGetStarted(outcome, 1)
      return prefs
    },
    reopen: async () => {
      prefs = GET_STARTED_OPEN
      return prefs
    },
  }
}

let fake: GetStartedApi | null = null

function getStartedApi(): GetStartedApi | null {
  const query = new URLSearchParams(window.location.search)
  if (isFake(query.get('fake'))) {
    fake ??= createFakeGetStarted(query.get('fakeEmpty') === '1')
    return fake
  }
  const setup = window.classify?.setup
  if (!setup?.getStarted || !setup.closeGetStarted || !setup.reopenGetStarted) return null
  return {
    get: () => setup.getStarted?.() ?? Promise.resolve(GET_STARTED_OPEN),
    close: (outcome) => setup.closeGetStarted?.(outcome) ?? Promise.resolve(GET_STARTED_OPEN),
    reopen: () => setup.reopenGetStarted?.() ?? Promise.resolve(GET_STARTED_OPEN),
  }
}

export async function closeGetStarted(outcome: GetStartedOutcome): Promise<void> {
  const api = getStartedApi()
  if (!api) return
  publish(await api.close(outcome))
}

export async function reopenGetStarted(): Promise<void> {
  const api = getStartedApi()
  if (!api) return
  publish(await api.reopen())
}

export function useGetStartedPrefs(): GetStartedPrefs | null {
  const [prefs, setPrefs] = useState<GetStartedPrefs | null>(null)
  useEffect(() => {
    const api = getStartedApi()
    if (!api) return
    let live = true
    const listener: Listener = (next) => {
      if (live) setPrefs(next)
    }
    listeners.add(listener)
    void api.get().then(listener, () => undefined)
    return () => {
      live = false
      listeners.delete(listener)
    }
  }, [])
  return prefs
}
