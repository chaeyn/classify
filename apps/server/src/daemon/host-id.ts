import { HostIdError, readOrCreateHostId as readOrCreatePackageHostId } from "@chaeyn/classify-sign-in";
import { DaemonError } from "./errors.js";

export const HOST_ID_FILENAME = "host-id";
export const SIGNIN_HOST_ID_FILENAME = "signin-host-id";

;

export async function readOrCreateHostId(path: string): Promise<string> {
  try {
    return await readOrCreatePackageHostId(path);
  } catch (error) {
    if (error instanceof HostIdError) throw new DaemonError("internal", error.message);
    throw error;
  }
}
