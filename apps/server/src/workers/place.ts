export interface PlaceDevice {
  readonly id: string;
  readonly primary: boolean;
  readonly problem: string | null;
  readonly freeMemory: number | null;
  readonly name?: string;
  readonly online?: boolean;
  readonly engineProblem?: string | null;
  readonly workspace?: boolean;
  readonly loadPerCore?: number | null;
  readonly activeWorkers?: number;
  readonly workerLimit?: number | null;
}

export interface PlaceInput {
  readonly devices: readonly PlaceDevice[];
  readonly folder: string;
  readonly jobDevice: string | null;
  readonly workspacePins: readonly WorkspacePin[];
  readonly botPin: string | null;
  readonly botChoice: string | null;
  readonly defaultDevice: string | null;
  readonly memoryFloor?: number | null;
}

export interface WorkspacePin {
  readonly folder: string;
  readonly device: string;
}

export interface FolderWorker {
  readonly id: string;
  readonly device: string;
  readonly folder: string;
}

export function activeFolderWorker(workers: readonly FolderWorker[], device: string, folder: string): FolderWorker | null {
  const wanted = trimmed(folder);
  return workers.find((worker) => worker.device === device && trimmed(worker.folder) === wanted) ?? null;
}

export type Placement =
  | { readonly placed: true; readonly device: string; readonly reason: string }
  | { readonly placed: false; readonly device: string | null; readonly reason: string; readonly choices: readonly string[] };

export const PLACEMENT_REASONS = {
  job: "pinned for this job",
  workspace: "pinned to the workspace",
  bot: "pinned to the bot",
  choice: "chosen by the bot",
  workspaceHere: "the workspace is already there",
  memory: "most free memory",
  default: "the default device",
  primary: "the main device",
} as const;

export function placeWorker(input: PlaceInput): Placement {
  if (input.jobDevice !== null) return pinned(input, input.jobDevice, PLACEMENT_REASONS.job);
  const workspace = workspacePinFor(input.workspacePins, input.folder);
  if (workspace !== null) return pinned(input, workspace, PLACEMENT_REASONS.workspace);
  if (input.botPin !== null) return pinned(input, input.botPin, PLACEMENT_REASONS.bot);
  if (isReady(input, input.botChoice)) {
    return { placed: true, device: input.botChoice, reason: PLACEMENT_REASONS.choice };
  }
  return automatic(input);
}

function problemOf(device: PlaceDevice, input: Pick<PlaceInput, "memoryFloor">): string | null {
  if (device.problem !== null) return device.problem;
  const label = device.name ?? device.id;
  if (device.online === false) return `the device ${label} is offline`;
  if (device.engineProblem !== undefined && device.engineProblem !== null) return device.engineProblem;
  const floor = input.memoryFloor;
  if (device.freeMemory !== null && floor !== undefined && floor !== null && device.freeMemory < floor) {
    return `the device ${label} has too little free memory`;
  }
  return null;
}

function crowdedProblem(device: PlaceDevice): string | null {
  const limit = device.workerLimit;
  const active = device.activeWorkers ?? 0;
  if (limit === undefined || limit === null || active < limit) return null;
  return `the device ${device.name ?? device.id} is already running ${String(active)} Workers`;
}

function autoProblem(device: PlaceDevice, input: Pick<PlaceInput, "memoryFloor">): string | null {
  return problemOf(device, input) ?? crowdedProblem(device);
}

export function coveringEntry<T extends { readonly folder: string }>(entries: readonly T[], folder: string): T | null {
  const covering = entries.filter((entry) => covers(entry.folder, folder));
  if (covering.length === 0) return null;
  return covering.reduce((best, entry) => (trimmed(entry.folder).length > trimmed(best.folder).length ? entry : best));
}

export function workspacePinFor(pins: readonly WorkspacePin[], folder: string): string | null {
  return coveringEntry(pins, folder)?.device ?? null;
}

function pinned(input: PlaceInput, id: string, reason: string): Placement {
  const device = input.devices.find((candidate) => candidate.id === id);
  if (device === undefined) {
    return { placed: false, device: null, reason: `${reason}, but the device ${id} is not registered`, choices: choicesOf(input) };
  }
  const problem = problemOf(device, input);
  if (problem !== null) return { placed: false, device: id, reason: `${reason}, but ${problem}`, choices: choicesOf(input) };
  return { placed: true, device: id, reason };
}

function automatic(input: PlaceInput): Placement {
  const ready = input.devices.filter((device) => autoProblem(device, input) === null);
  const withWorkspace = ready.filter((device) => device.workspace === true);
  const candidates = withWorkspace.length === 0 ? ready : withWorkspace;
  const narrowed = candidates.length < ready.length;
  const roomiest = mostFreeMemory(candidates);
  if (roomiest !== null) {
    const reason = narrowed && roomiest.workspace === true ? PLACEMENT_REASONS.workspaceHere : PLACEMENT_REASONS.memory;
    return { placed: true, device: roomiest.id, reason };
  }
  const fallback = ready.find((device) => device.id === input.defaultDevice);
  if (fallback !== undefined) return { placed: true, device: fallback.id, reason: PLACEMENT_REASONS.default };
  const primary = ready.find((device) => device.primary);
  if (primary !== undefined) return { placed: true, device: primary.id, reason: PLACEMENT_REASONS.primary };
  return { placed: false, device: null, reason: "no device can run this job", choices: choicesOf(input, autoProblem) };
}

function choicesOf(input: PlaceInput, check: typeof problemOf = problemOf): readonly string[] {
  const problems = input.devices.map((device) => check(device, input));
  const failed = problems.filter((problem): problem is string => problem !== null);
  return failed.length < problems.length ? [...failed, "choose another device"] : failed;
}

function mostFreeMemory(devices: readonly PlaceDevice[]): PlaceDevice | null {
  let best: PlaceDevice | null = null;
  for (const device of devices) {
    if (device.freeMemory === null || device.freeMemory <= 0) continue;
    if (best === null || better(device, best)) best = device;
  }
  return best;
}

function better(candidate: PlaceDevice, best: PlaceDevice): boolean {
  const free = candidate.freeMemory ?? 0;
  const bestFree = best.freeMemory ?? 0;
  if (free !== bestFree) return free > bestFree;
  const load = loadOf(candidate);
  const bestLoad = loadOf(best);
  if (load !== bestLoad) return load < bestLoad;
  return candidate.primary && !best.primary;
}

function loadOf(device: PlaceDevice): number {
  return device.loadPerCore ?? Number.POSITIVE_INFINITY;
}

function isReady(input: PlaceInput, id: string | null): id is string {
  if (id === null) return false;
  const device = input.devices.find((candidate) => candidate.id === id);
  return device !== undefined && problemOf(device, input) === null;
}

function covers(pinFolder: string, folder: string): boolean {
  const base = trimmed(pinFolder);
  const target = trimmed(folder);
  return target === base || target.startsWith(`${base}/`);
}

function trimmed(folder: string): string {
  const cut = folder.replace(/\/+$/, "");
  return cut.length === 0 ? "/" : cut;
}
