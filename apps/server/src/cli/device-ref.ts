import { UsageError } from "../daemon/errors.js";
import { callMethod } from "./client.js";

const PRIMARY = "primary";

export async function deviceIdFor(socketPath: string, env: NodeJS.ProcessEnv | undefined, ref: string): Promise<string> {
  const { devices } = await callMethod(socketPath, "device.list", {}, undefined, env);
  if (devices.some((device) => device.id === ref)) return ref;
  const wanted = ref.toLowerCase();
  const named = devices.filter((device) => !device.revoked && device.name.toLowerCase() === wanted);
  if (named.length > 1) throw new UsageError(`more than one device is named ${ref}; give its id from classify device ls`);
  const primary = wanted === PRIMARY ? devices.find((device) => device.kind === PRIMARY) : undefined;
  return named[0]?.id ?? primary?.id ?? ref;
}
