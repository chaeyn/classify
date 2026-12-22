export const WORKER_PROMPT_HINT =
  "Your shell has the `classify` command for read-only lookups: `classify web search <query>`, `classify history <query>`, `classify connector search <query>`, and `classify connector call <connection> <tool> ...`.";

export function promptWithWorkerHint(prompt: string, enabled: boolean): string {
  return enabled ? `${prompt}\n\n${WORKER_PROMPT_HINT}` : prompt;
}
