import { ICLOUD_ACCESS_STATES, type DeviceResult } from "@chaeyn/classify-protocol";
import { spawnRunner, type CommandRunner } from "../desktop/runner.js";
import type { DeviceRequestHandlers } from "../join/requests.js";
import { MethodError } from "../protocol/errors.js";
import { runHelper, type HelperAnswer } from "./helper.js";
import { PlanError, planCall } from "./plan.js";
import { ICLOUD_SERVICES, macTool, type ICloudService } from "./tools.js";

export type ICloudAccess = DeviceResult<"icloud.access">;
type ICloudCallResult = DeviceResult<"icloud.call">;

export type ICloudWaiting = (service: ICloudService) => void;

type ICloudLog = (level: "info" | "error", event: string, fields: Readonly<Record<string, string | number>>) => void;

export interface MacICloud {
  access(prompt: boolean, waiting?: ICloudWaiting): Promise<ICloudAccess>;
  call(tool: string, args: unknown): Promise<ICloudCallResult>;
}

interface MacICloudOptions {
  readonly run?: CommandRunner;
  readonly platform?: NodeJS.Platform;
  readonly now?: () => Date;
  readonly log?: ICloudLog;
  readonly promptSeconds?: number;
}

const TEXT_MAX = 100_000;
const PROMPT_SECONDS = 120;
const PROMPTED: readonly ICloudService[] = ["calendar", "reminders", "contacts"];

export const SERVICE_TITLE: Readonly<Record<ICloudService, string>> = {
  calendar: "Calendar",
  reminders: "Reminders",
  contacts: "Contacts",
  mail: "Mail",
};

export function settingsPath(service: ICloudService): string {
  if (service === "mail") return "System Settings → Privacy & Security → Automation, and allow Classify to control Mail";
  const pane = service === "calendar" ? "Calendars" : SERVICE_TITLE[service];
  return `System Settings → Privacy & Security → ${pane}, and turn on Classify`;
}

export function deniedText(service: ICloudService, state: string): string {
  const title = SERVICE_TITLE[service];
  if (state === "restricted") return `${title} is restricted on this Mac by a profile or Screen Time, so Classify cannot use it.`;
  if (state === "not_determined") return `${title} has not been allowed yet. Connect iCloud on this Mac again to see the macOS prompt.`;
  return `${title} is not allowed for Classify on this Mac. To change it, open ${settingsPath(service)}.`;
}

function missingText(service: ICloudService): string {
  if (service === "mail") return "Mail on this Mac has no iCloud account. Add it in Mail → Settings → Accounts.";
  const what = service === "calendar" ? "Calendars" : SERVICE_TITLE[service];
  return `This Mac has no iCloud ${SERVICE_TITLE[service]}. Turn on ${what} under System Settings → your Apple Account → iCloud.`;
}

export function createMacICloud(options: MacICloudOptions = {}): MacICloud {
  const run = options.run ?? spawnRunner;
  const platform = options.platform ?? process.platform;
  const now = options.now ?? (() => new Date());
  const needMac = (): void => {
    if (platform !== "darwin") throw new MethodError("unavailable", "iCloud on this Mac needs macOS, and this device is not a Mac.");
  };
  const log = options.log ?? (() => undefined);
  const promptSeconds = options.promptSeconds ?? PROMPT_SECONDS;
  const helper = async (request: Readonly<Record<string, unknown>>): Promise<HelperAnswer> => {
    const started = Date.now();
    const op = String(request.op);
    try {
      const answer = await runHelper(run, request);
      log("info", "icloud-helper", { op, ms: Date.now() - started, ok: answer.ok ? "yes" : "no" });
      return answer;
    } catch (error) {
      log("error", "icloud-helper", { op, ms: Date.now() - started, ok: "no" });
      throw error;
    }
  };
  const ask = async (service: ICloudService, waiting: ICloudWaiting | undefined): Promise<ICloudAccess[ICloudService]> => {
    waiting?.(service);
    const started = Date.now();
    const answer = await helper({ op: "ask", service, seconds: promptSeconds });
    if (!answer.ok || !("result" in answer)) throw new MethodError("internal", "The iCloud helper on this Mac did not answer.");
    const state = stateOf((answer.result as { state?: unknown } | null)?.state);
    log("info", "icloud-prompt", { service, state, ms: Date.now() - started });
    return state;
  };
  return {
    async access(prompt, waiting) {
      needMac();
      const answer = await helper({ op: "access" });
      if (!answer.ok || !("result" in answer)) throw new MethodError("internal", "The iCloud helper on this Mac did not answer.");
      const states: Record<ICloudService, ICloudAccess[ICloudService]> = { ...accessOf(answer.result) };
      if (!prompt) return states;
      for (const service of PROMPTED) {
        if (states[service] === "not_determined") states[service] = await ask(service, waiting);
      }
      states.mail = await ask("mail", waiting);
      return states;
    },
    async call(tool, args) {
      needMac();
      if (macTool(tool) === undefined) return { ok: false, text: "This connection has no tool with that name." };
      let request;
      try {
        request = planCall(tool, args, now().getTime());
      } catch (error) {
        if (error instanceof PlanError) return { ok: false, text: error.message };
        throw error;
      }
      return callText(await helper(request));
    },
  };
}

function callText(answer: HelperAnswer): ICloudCallResult {
  if (answer.ok) return { ok: true, text: clip(JSON.stringify(answer.result ?? null)) };
  if ("denied" in answer && isService(answer.denied)) return { ok: false, text: deniedText(answer.denied, answer.state) };
  if ("missing" in answer && isService(answer.missing)) return { ok: false, text: missingText(answer.missing) };
  if ("error" in answer && typeof answer.error === "string") return { ok: false, text: clip(answer.error) };
  return { ok: false, text: "The iCloud helper on this Mac failed." };
}

function stateOf(raw: unknown): ICloudAccess[ICloudService] {
  return ICLOUD_ACCESS_STATES.find((item) => item === raw) ?? "unknown";
}

function accessOf(value: unknown): ICloudAccess {
  const record = typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
  return { calendar: stateOf(record.calendar), reminders: stateOf(record.reminders), contacts: stateOf(record.contacts), mail: stateOf(record.mail) };
}

function isService(value: unknown): value is ICloudService {
  return ICLOUD_SERVICES.some((service) => service === value);
}

function clip(text: string): string {
  return text.length <= TEXT_MAX ? text : `${text.slice(0, TEXT_MAX - 40)} … (cut at ${String(TEXT_MAX)} characters)`;
}

export function icloudRequestHandlers(mac: MacICloud): DeviceRequestHandlers {
  return {
    "icloud.access": (params, context) =>
      mac.access(params.prompt, (service) => {
        context.part({ waiting: service });
      }),
    "icloud.call": (params) => mac.call(params.tool, params.arguments),
  };
}
