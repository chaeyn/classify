export type PaneActivity = 'foreground' | 'background' | 'suspended'

export const TERMINAL_SCROLLBACK_LINES: Record<PaneActivity, number> = {
  foreground: 2_000,
  background: 500,
  suspended: 120,
}

export const BACKGROUND_WRITE_INTERVAL_MS = 100

export const SUSPENDED_OUTPUT_CAP_BYTES = 64 * 1024

type PaneActivityInput = {
  readonly documentHidden: boolean
  readonly paneVisible: boolean
  readonly focused: boolean
}

export function resolvePaneActivity(input: PaneActivityInput): PaneActivity {
  if (input.documentHidden || !input.paneVisible) return 'suspended'
  if (!input.focused) return 'background'
  return 'foreground'
}

export const DISABLE_PANE_LEAN_FLAG = '__CLASSIFY_DISABLE_PANE_LEAN__'

function paneLeanDisabled(
  global: { readonly [DISABLE_PANE_LEAN_FLAG]?: boolean } = globalThis as {
    readonly [DISABLE_PANE_LEAN_FLAG]?: boolean
  },
): boolean {
  return global[DISABLE_PANE_LEAN_FLAG] === true
}

export function resolvePaneActivityForRuntime(
  input: PaneActivityInput,
  global?: { readonly [DISABLE_PANE_LEAN_FLAG]?: boolean },
): PaneActivity {
  if (paneLeanDisabled(global)) return 'foreground'
  return resolvePaneActivity(input)
}

export const LEAN_PANE_REFERENCE_LAYOUT = {
  chat: 1,
  terminalOrRun: 6,
  browser: 2,
  poppedOutWindows: 1,
} as const

export const LEAN_PANE_MEMORY_BUDGET_MB = {
  defaultLayoutTotal: 580,
  referenceLayoutTotal: 1_200,
  referenceIdleCpuPercent: 8,
} as const
