import { CLOUDFLARE_ACCESS_ENV_NAMES } from "../join/cloudflare-access.js";
import { CREDENTIALS_DIRECTORY_ENV } from "../secrets/names.js";
import { insideLaunchdJob, LAUNCHD_LABEL, SERVICE_MARKER } from "../service/marker.js";

const STRIPPED_ENV = new Set<string>(["TMUX", "TMUX_PANE", CREDENTIALS_DIRECTORY_ENV, ...CLOUDFLARE_ACCESS_ENV_NAMES]);

export function runEnvOf(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const next: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(env)) {
    if (STRIPPED_ENV.has(name) || value === undefined) continue;
    next[name] = value;
  }
  if (insideLaunchdJob(env)) next[SERVICE_MARKER] = LAUNCHD_LABEL;
  return next;
}
