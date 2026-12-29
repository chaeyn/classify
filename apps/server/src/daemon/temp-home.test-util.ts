import { createServer } from "node:http";
import { chmodSync, lstatSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const directories: string[] = [];

export function cleanSealingEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const next = { ...env };
  delete next.CREDENTIALS_DIRECTORY;
  return next;
}

export function tempHome(): { readonly home: string; readonly dataDir: string } {
  const home = mkdtempSync(join(tmpdir(), "classify-home-"));
  directories.push(home);
  return { home, dataDir: join(home, "maru") };
}

function makeWritable(path: string): void {
  let stat: ReturnType<typeof lstatSync>;
  try {
    stat = lstatSync(path);
  } catch {
    return;
  }
  if (stat.isSymbolicLink()) return;
  if (stat.isDirectory()) {
    try {
      chmodSync(path, 0o755);
    } catch {
      return;
    }
    for (const name of readdirSync(path)) makeWritable(join(path, name));
  } else {
    try {
      chmodSync(path, 0o644);
    } catch {
      return;
    }
  }
}

export function removeTempHomes(): void {
  for (const dir of directories.splice(0)) {
    makeWritable(dir);
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
}

export async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      resolve();
    });
  });
  const address = server.address();
  if (address === null || typeof address === "string") {
    server.close();
    throw new Error("no port");
  }
  const { port } = address;
  await new Promise<void>((resolve, reject) => {
    server.close((error) => {
      if (error) reject(error);
      else resolve();
    });
  });
  return port;
}
