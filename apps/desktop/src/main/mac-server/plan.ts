import { compareReleaseVersions } from '@chaeyn/classify-protocol'

export type InstalledServer =
  | { readonly kind: 'none' }
  | {
      readonly kind: 'present'
      readonly by: 'app' | 'script'
      readonly version: string | null
      readonly agent: boolean
    }

export type AppPairing = 'none' | 'this-mac' | 'other'

export type JoinState = 'none' | 'this-primary' | 'other-primary' | 'mismatch'

export type MacServerFacts =
  | { readonly kind: 'unsupported' }
  | { readonly kind: 'off' }
  | {
      readonly kind: 'on'
      readonly bundled: string
      readonly installed: InstalledServer
      readonly leftover: boolean
      readonly pairing: AppPairing
      readonly join: JoinState
    }

export type InstallStep =
  | { readonly step: 'copy' }
  | { readonly step: 'start' }
  | { readonly step: 'swap'; readonly restart: 'kickstart' | 'start' }

export type RoleStep = 'connect' | 'join' | 'main' | 'joined'

type MacServerPlan =
  | { readonly kind: 'unsupported' }
  | { readonly kind: 'off' }
  | { readonly kind: 'recover' }
  | { readonly kind: 'mismatch'; readonly bundled: string }
  | {
      readonly kind: 'run'
      readonly bundled: string
      readonly steps: readonly InstallStep[]
      readonly newer: string | null
      readonly role: RoleStep
    }

const ROLE: Record<AppPairing, Record<Exclude<JoinState, 'mismatch'>, RoleStep>> = {
  none: { none: 'connect', 'this-primary': 'joined', 'other-primary': 'joined' },
  'this-mac': { none: 'main', 'this-primary': 'main', 'other-primary': 'main' },
  other: { none: 'join', 'this-primary': 'joined', 'other-primary': 'join' },
}

function installSteps(
  installed: InstalledServer,
  bundled: string,
): { steps: readonly InstallStep[]; newer: string | null } {
  if (installed.kind === 'none')
    return { steps: [{ step: 'copy' }, { step: 'start' }], newer: null }
  const order =
    installed.version === null ? -1 : (compareReleaseVersions(installed.version, bundled) ?? -1)
  if (order > 0) return { steps: [], newer: installed.version }
  if (installed.by === 'script') {
    return { steps: [{ step: 'swap', restart: 'start' }], newer: null }
  }
  if (order === 0) return { steps: installed.agent ? [] : [{ step: 'start' }], newer: null }
  return {
    steps: [{ step: 'swap', restart: installed.agent ? 'kickstart' : 'start' }],
    newer: null,
  }
}

export function planMacServer(facts: MacServerFacts): MacServerPlan {
  if (facts.kind !== 'on') return facts
  if (facts.leftover) return { kind: 'recover' }
  if (facts.join === 'mismatch') return { kind: 'mismatch', bundled: facts.bundled }
  return {
    kind: 'run',
    bundled: facts.bundled,
    ...installSteps(facts.installed, facts.bundled),
    role: ROLE[facts.pairing][facts.join],
  }
}

export function versionOfLine(line: string): string | null {
  const text = line.trim()
  const release = /^release v(\S+)$/.exec(text)?.[1]
  const beta = /^beta (\S+) \(commit \S+\)$/.exec(text)?.[1]
  const version = release ?? beta ?? null
  return version !== null && compareReleaseVersions(version, version) === 0 ? version : null
}
