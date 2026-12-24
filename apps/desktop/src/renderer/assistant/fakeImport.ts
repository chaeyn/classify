import type { ClassifyBridge } from '../../shared/bridge'
import type { ImportApi, ImportRunResult } from '../../shared/import'
import { isFake } from './demoMode'

export const FAKE_IMPORT_REPORT = `| Kind | Source | Imported |
| --- | --- | --- |
| sessions | 2 | 2 |
| messages | 4 | 4 |
| steps | 1 | 1 |
| memory files | 1 | 1 |
| skills | 0 | 0 |
`

let fake: ImportApi | null = null

export function importApi(): ImportApi {
  if (typeof window === 'undefined') return disconnectedImportApi()
  const query = new URLSearchParams(window.location.search)
  if (isFake(query.get('fake'))) return fakeImportApi()
  const bridge = (window as { classify?: ClassifyBridge }).classify
  return bridge?.import ?? disconnectedImportApi()
}

function fakeImportApi(): ImportApi {
  if (fake !== null) return fake
  fake = {
    async run(request, onProgress) {
      onProgress('Reading 1 of 1')
      const conflict = new URLSearchParams(window.location.search).get('fakeImport') === 'conflict'
      if (conflict) return { ok: false, conflict: true }
      const result: ImportRunResult = {
        ok: true,
        report: FAKE_IMPORT_REPORT,
        folder: 'import/codex-2026-01-02',
        done: !request.dryRun,
      }
      return result
    },
    async saveSkill() {
      return { ok: true, path: 'SKILL.md' }
    },
    async pickBundle() {
      return { ok: true, path: 'classify-from-grok-bot.zip' }
    },
    async pickFolder() {
      return { ok: true, path: 'export' }
    },
  }
  return fake
}

function disconnectedImportApi(): ImportApi {
  const error = { ok: false as const, error: 'Not connected to a Classify Server.' }
  return {
    run: async () => error,
    saveSkill: async () => error,
    pickBundle: async () => error,
    pickFolder: async () => error,
  }
}
