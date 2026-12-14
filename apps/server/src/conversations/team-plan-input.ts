export interface PlanResultLine {
  readonly bot: string;
  readonly text: string;
}

export function planStepInput(input: {
  readonly post: string;
  readonly task: string;
  readonly results: readonly PlanResultLine[];
  readonly resume?: string;
}): string {
  const parts: string[] = [];
  const task = input.task.trim();
  if (task.length > 0) parts.push(task);
  parts.push(input.post);
  if (input.results.length > 0) {
    const results = input.results.map((result) => `${result.bot}: ${result.text}`).join("\n\n");
    parts.push(`Results from earlier steps:\n${results}`);
  }
  const resume = input.resume?.trim() ?? "";
  if (resume.length > 0) parts.push(`The person's answer:\n${resume}`);
  return parts.join("\n\n");
}

export function planReportInput(input: {
  readonly post: string;
  readonly results: readonly PlanResultLine[];
}): string {
  const results = input.results.map((result) => `${result.bot}: ${result.text}`).join("\n\n");
  return [
    "The person's team post:",
    input.post,
    "Results from the team:",
    results.length === 0 ? "(no results)" : results,
    "Write the single reply to the person. Use the results. Do not mention the plan or the steps.",
  ].join("\n\n");
}