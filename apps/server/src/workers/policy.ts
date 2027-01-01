import type { DatabaseSync } from "node:sqlite";
import type { Params } from "@chaeyn/classify-protocol";
import { text } from "../db/rows.js";

type Start = Params<"worker.start">;
type Completion = NonNullable<Params<"bot.message">["require"]>;

export function originalText(db: DatabaseSync, request: string): string {
  const row = db.prepare("SELECT text FROM messages WHERE id=? AND kind='user'").get(request);
  return row === undefined ? "" : text(row, "text");
}

const STOP = /\b(?:do\s+not|don['’]t|never|no|without|avoid|skip)\s+(?:auto[- ]?)?merg(?:e|ing)\b|\b(?:review|pr) only\b|\bstop (?:at|before) (?:the )?(?:pr|merge)\b/iu;
const STOP_KO = /(?:머지|병합)(?:는|를|까지)?\s*(?:하지\s*(?:마|말|않)|금지|보류|제외|없이|말고|안\s*해)|(?:리뷰|검토|PR)(?:까지)?만/iu;
const STATUS = /\b(?:merge (?:status|conflicts?|history|queue|strategy|base)|how to merge)\b|(?:머지|병합)\s*(?:상태|여부|됐|되었|방법|충돌)/iu;
const MERGE = /(?:머지|병합)\s*(?:까지|해|하자|하라|하고|하도록|진행|완료|를\s*(?:해|진행|완료)|$)|\b(?:and |then |please |to |^|[,;]\s*)merge\b|\bmerge (?:it|them|the|this|both|after|once|when|pr|#\d+)\b/iu;
const CHECKS = /\b(?:ci|checks?)\s+(?:passes|passed|pass|green)|\b(?:pass|verify|wait for) (?:the )?(?:ci|checks)\b|(?:ci|체크|검사)\s*(?:가|를|까지)?\s*(?:통과|성공|확인)/iu;
const CHANGE = /\b(?:fix|implement|resolve|address|tackle)\b|수정|구현|해결|처리|고쳐|작업/iu;

function excludesMerge(value: string): boolean {
  return STOP.test(value) || STOP_KO.test(value) || STATUS.test(value);
}

export function completionFor(origin: string, assignment: string, ...levels: unknown[]): Completion | undefined {
  if (levels.includes("merge")) return "merge";
  if (!excludesMerge(origin) && (MERGE.test(origin.trim()) || (!excludesMerge(assignment) && MERGE.test(assignment.trim())))) return "merge";
  if (levels.includes("checks") || CHECKS.test(origin) || CHECKS.test(assignment)) return "checks";
  if (levels.includes("run")) return "run";
  return undefined;
}

export function linkedRequirement(origin: string, assignment: string): Completion {
  return excludesMerge(origin) || excludesMerge(assignment) ? "run" : "merge";
}

export function codingAssignment(value: string): boolean {
  return CHANGE.test(value) && /#\d+|\b(?:code|issue|bug|pr|repository|repo|patch)\b|코드|이슈|버그|저장소/iu.test(value);
}

export function serialRequest(value: string): boolean {
  return /순차|순서대로|차례로|하나씩|직렬|병렬(?:로)?\s*하지\s*(?:마|말)|\b(?:serially|sequentially|in order|one at a time|one by one|no parallelism)\b/iu.test(value);
}

const GROUP = /#\d+(?:(?:[\s,、&+]+|\s*(?:and|와|과|랑|및)\s*)#\d+)+/iu;
const SHARED = /\b(?:before|then|depends?|blocked|together|single pr|one pr|except|only|compare|review|instead)\b|\bafter\s+#|의존|끝나|이후|다음에|먼저|제외|빼고|말고|하나의|한\s*(?:개|PR)|비교|검토|리뷰|https?:|\w+#\d+/iu;
const PARALLEL = /\b(?:independent|in parallel|concurrently)\b|병렬|독립|동시에|각각/iu;

export function independentTasks(origin: string, start: Start, direct: boolean): { title: string; prompt: string }[] {
  const prompt = start.prompt ?? "";
  const input = origin + "\n" + prompt;
  if (start.links !== undefined || start.worktree === false || SHARED.test(input) || serialRequest(input)) return [];
  const [header, ...lines] = prompt.trim().split(/\r?\n/u);
  if (header && PARALLEL.test(header) && lines.length >= 2 && lines.length <= 8 && lines.every((line) => /^[-*]\s+\S/u.test(line))) {
    return lines.map((line) => ({ title: line.slice(2).trim().slice(0, 200), prompt: header + "\n" + line }));
  }
  if (!CHANGE.test(input)) return [];
  const source = direct && !prompt.includes("#") && PARALLEL.test(origin) ? origin : prompt;
  const group = GROUP.exec(source)?.[0];
  if (group === undefined || source.replace(group, "").includes("#")) return [];
  const issues = [...new Set(group.match(/#\d+/gu))];
  if (issues.length < 2 || issues.length > 8) return [];
  const tasks = issues.map((issue) => ({
    title: (issue + " " + start.title.replace(GROUP, "").trim()).trim().slice(0, 200),
    prompt: source === prompt ? prompt.replace(group, issue) : "Scope: " + issue + "\n" + prompt,
  }));
  return tasks.some((task) => task.prompt.length > 8000) ? [] : tasks;
}
