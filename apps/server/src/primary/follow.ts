import type { Reach } from "@chaeyn/classify-protocol";
import { DaemonError } from "../daemon/errors.js";
import { cloudflareAccessHeaderProvider } from "../join/cloudflare-access.js";
import { readDeviceKey, readJoin, writeJoin } from "../join/files.js";
import { reachText } from "../join/primary.js";
import { checkReach, type DialReach } from "./dial.js";
import type { TargetService } from "./receive.js";

export async function followPrimary(input: {
  readonly dataDir: string;
  readonly reach: Reach;
  readonly service: TargetService;
  readonly env?: NodeJS.ProcessEnv;
  readonly dial?: DialReach;
}): Promise<string> {
  const record = await readJoin(input.dataDir);
  if (record === null)
    throw new DaemonError(
      "refused",
      "this computer is not a joined device. classify primary follow runs on a joined device.",
    );
  const privateKey = await readDeviceKey(input.dataDir, record.publicKey);
  await checkReach(
    input.reach,
    { device: record.device, privateKey },
    input.dial,
    cloudflareAccessHeaderProvider(input.dataDir, input.env ?? process.env),
  );
  const primary = reachText(input.reach);
  await input.service.stop();
  await writeJoin(input.dataDir, { ...record, primary, reach: input.reach, reaches: [input.reach] });
  await input.service.start();
  return primary;
}
