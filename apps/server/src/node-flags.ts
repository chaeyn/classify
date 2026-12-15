export const SEMI_SPACE_FLAG = "--max-semi-space-size=1";

export function hasSemiSpaceFlag(execArgv: readonly string[]): boolean {
  return execArgv.some((arg) => arg === "--max-semi-space-size" || arg.startsWith("--max-semi-space-size="));
}

export function nodeArgs(execPath: string, args: readonly string[]): readonly string[] {
  return execPath === process.execPath ? [SEMI_SPACE_FLAG, ...args] : args;
}
