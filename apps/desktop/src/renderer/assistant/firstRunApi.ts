import type { FirstRunApi } from '../../shared/first-run'
import { isFake } from './demoMode'

const FAKE: FirstRunApi = {
  detect: () =>
    Promise.resolve({
      localModels: [
        {
          id: 'ollama',
          label: 'Ollama',
          baseUrl: 'http://127.0.0.1:11434/v1',
          model: 'llama3.2',
        },
      ],
      agents: ['claude-code', 'codex'],
    }),
}

export function firstRunApi(): FirstRunApi | null {
  if (typeof window === 'undefined') return null
  if (isFake(new URLSearchParams(window.location.search).get('fakeFirstRun'))) return FAKE
  return window.classify?.firstRun ?? null
}
