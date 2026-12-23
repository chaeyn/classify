import type { RunsSource } from '@chaeyn/classify-runner'

export type TmuxVersionSource = Pick<RunsSource, 'location' | 'tmux'>

export function createTmuxVersionCache(): {
  version(source: TmuxVersionSource): Promise<string>
} {
  const cache = new Map<string, Promise<string>>()
  return {
    version(source) {
      const id = source.location.id
      const cached = cache.get(id)
      if (cached) return cached
      const pending = source.tmux(['-V']).then((result) => {
        if (!result.ok) return `failed: ${result.error ?? 'no detail'}`
        const text = result.stdout.trim()
        return text === '' ? 'unknown' : text
      })
      cache.set(id, pending)
      return pending
    },
  }
}
