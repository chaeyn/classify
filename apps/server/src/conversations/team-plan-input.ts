export interface PlanResultLine {
  readonly bot: string;
  readonly text: string;
}

export interface PlanWorkerLine {
  readonly name: string;
  readonly task: string;
}

export function planStepInput(input: {
  readonly post: string;
  readonly task: string;
  readonly results: readonly PlanResultLine[];
  readonly resume?: string;
  readonly thread?: string;
  readonly resumeOnly?: boolean;
}): string {
  const parts: string[] = [];
  const thread = input.thread?.trim() ?? "";
  if (thread.length > 0) parts.push(thread);
  const resume = input.resume?.trim() ?? "";
  if (input.resumeOnly !== true) {
    const task = input.task.trim();
    if (task.length > 0) parts.push(task);
    parts.push(input.post);
    if (input.results.length > 0) {
      const results = input.results.map((result) => `${result.bot}: ${result.text}`).join("\n\n");
      parts.push(`Results from earlier steps:\n${results}`);
    }
  }
  if (resume.length > 0) parts.push(`The person's answer:\n${resume}`);
  return parts.join("\n\n");
}

export function planAnswererInput(input: {
  readonly post: string;
  readonly workers: readonly PlanWorkerLine[];
  readonly thread?: string;
}): string {
  const thread = input.thread?.trim() ?? "";
  const assignments = input.workers.map((worker) => {
    const task = worker.task.trim().length > 0 ? worker.task.trim() : "the post";
    return `${worker.name} is doing: ${task}. You report.`;
  });
  const first = input.workers[0]?.name;
  const attribution =
    first === undefined
      ? "When you report another member's result, name who did it."
      : `When you report another member's result, name who did it (for example, "${first} created #2001"). Do not claim their work as your own.`;
  return [
    ...(thread.length > 0 ? [thread] : []),
    "You are the answerer for this team post.",
    ...assignments,
    attribution,
    "The person's team post:",
    input.post,
  ].join("\n\n");
}

export function planReportInput(input: {
  readonly post: string;
  readonly results: readonly PlanResultLine[];
  readonly thread?: string;
}): string {
  const thread = input.thread?.trim() ?? "";
  const results = input.results.map((result) => `${result.bot}: ${result.text}`).join("\n\n");
  const first = input.results[0]?.bot;
  const attribution =
    first === undefined
      ? "Write the single reply to the person. Use the results. Do not mention the plan or the steps."
      : `Write the single reply to the person. Use the results. Name each member who did the work, for example "${first} created #2001". Do not claim another member's work as your own. Do not mention the plan or the steps.`;
  return [
    ...(thread.length > 0 ? [thread] : []),
    "The person's team post:",
    input.post,
    "Results from the team:",
    results.length === 0 ? "(no results)" : results,
    attribution,
  ].join("\n\n");
}
