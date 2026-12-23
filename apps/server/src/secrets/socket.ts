import { request as httpRequest } from "node:http";
import { isPlainObject } from "@chaeyn/classify-protocol";
import { DaemonError } from "../daemon/errors.js";

const UNLOCK_TIMEOUT_MS = 15_000;

export async function postUnlock(socketPath: string, passphrase: string): Promise<void> {
  const payload = JSON.stringify({ passphrase });
  const response = await post(socketPath, "/unlock", payload);
  if (response.statusCode === 200 && isOk(response.body)) return;
  const message = safeMessage(response.body, passphrase);
  const code = errorCode(response.body) ?? "unlock-failed";
  throw new DaemonError(code, message);
}

function post(socketPath: string, pathname: string, payload: string): Promise<{ readonly statusCode: number; readonly body: unknown }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        socketPath,
        path: pathname,
        method: "POST",
        headers: {
          "content-type": "application/json; charset=utf-8",
          "content-length": Buffer.byteLength(payload),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => {
          chunks.push(chunk);
        });
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          try {
            resolve({ statusCode: res.statusCode ?? 0, body: JSON.parse(text) as unknown });
          } catch (error) {
            reject(new DaemonError("bad-response", "the daemon returned non-JSON", { cause: error }));
          }
        });
      },
    );
    req.setTimeout(UNLOCK_TIMEOUT_MS, () => {
      req.destroy(new DaemonError("unreachable", "the daemon did not answer in time"));
    });
    req.on("error", (error) => {
      if (error instanceof DaemonError) {
        reject(error);
        return;
      }
      reject(new DaemonError("unreachable", "the daemon is not running", { cause: error }));
    });
    req.end(payload);
  });
}

function isOk(body: unknown): boolean {
  return isPlainObject(body) && body.ok === true;
}

function errorCode(body: unknown): string | undefined {
  if (!isPlainObject(body) || !isPlainObject(body.error)) return undefined;
  const code = body.error.code;
  return typeof code === "string" ? code : undefined;
}

function safeMessage(body: unknown, passphrase: string): string {
  if (!isPlainObject(body) || !isPlainObject(body.error) || typeof body.error.message !== "string") {
    return "unlock failed";
  }
  const message = body.error.message;
  if (message.length === 0 || message.length > 300 || message.includes(passphrase)) return "unlock failed";
  return message;
}
