import { createWriteStream, type WriteStream } from "node:fs";
import { chmod } from "node:fs/promises";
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
        event,
        ...fields,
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

function opened(stream: WriteStream): Promise<void> {
  if (!stream.pending) return Promise.resolve();
  return new Promise((resolve, reject) => {
    stream.once("open", () => {
      resolve();
    });
    stream.once("error", reject);
  });
}
