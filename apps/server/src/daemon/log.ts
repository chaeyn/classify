import { createWriteStream, type WriteStream } from "node:fs";
import { chmod } from "node:fs/promises";
import { redactCloudflareAccessText } from "../join/cloudflare-access.js";
import { FILE_MODE } from "./paths.js";

export type LogLevel = "info" | "warn" | "error";

export interface Logger {
  write(level: LogLevel, event: string, fields?: Readonly<Record<string, string | number>>): void;
  close(): Promise<void>;
}

export async function createLogger(filePath: string, sink: (line: string) => void): Promise<Logger> {
  const stream = createWriteStream(filePath, { flags: "a", mode: FILE_MODE });
  stream.on("error", (error: Error) => {
    sink(`classify: log write failed: ${error.message}\n`);
  });
  await opened(stream);
  await chmod(filePath, FILE_MODE);

  return {
    write(level, event, fields) {
      const line = `${JSON.stringify({
        ts: new Date().toISOString(),
        level,
        event: redactCloudflareAccessText(event),
        ...sanitizeFields(fields),
      })}\n`;
      stream.write(line);
      sink(line);
    },
    close() {
      return new Promise((resolve, reject) => {
        stream.once("error", reject);
        stream.end(() => {
          resolve();
        });
      });
    },
  };
}

function sanitizeFields(
  fields: Readonly<Record<string, string | number>> | undefined,
): Record<string, string | number> | undefined {
  if (fields === undefined) return undefined;
  const out: Record<string, string | number> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (/cf[-_]?access[-_]?client[-_]?(?:id|secret)/i.test(key)) {
      out[key] = "[redacted]";
    } else {
      out[key] = typeof value === "string" ? redactCloudflareAccessText(value) : value;
    }
  }
  return out;
}

function opened(stream: WriteStream): Promise<void> {
  if (!stream.pending) return Promise.resolve();
  return new Promise((resolve, reject) => {
    stream.once("open", () => {
      resolve();
    });
    stream.once("error", reject);
  });
}
