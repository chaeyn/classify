import { chmod, readFile, rename, writeFile } from "node:fs/promises";
import { integer, object, parse } from "@chaeyn/classify-protocol";
import { DaemonError, errorCode } from "./errors.js";
import { DEFAULT_PORT, FILE_MODE } from "./paths.js";

interface DaemonConfig {
  readonly port: number;
}

const configSchema = object({
  port: integer({ min: 1, max: 65535 }),
});

export function parseConfig(text: string): DaemonConfig {
  let value: unknown;
  try {
    value = JSON.parse(text) as unknown;
  } catch (error) {
    throw new DaemonError("config-invalid", "config.json is not valid JSON", { cause: error });
  }
  const parsed = parse(configSchema, value);
  if (!parsed.ok) {
    const detail = parsed.issues
      .map((issue) => (issue.path.length === 0 ? issue.message : `${issue.path}: ${issue.message}`))
      .join("; ");
    throw new DaemonError("config-invalid", `config.json: ${detail}`);
  }
  return { port: parsed.value.port };
}

export async function readConfig(filePath: string): Promise<DaemonConfig> {
  let text: string;
  try {
    text = await readFile(filePath, "utf8");
  } catch (error) {
    if (errorCode(error) === "ENOENT") {
      throw new DaemonError("config-missing", "config.json is missing", { cause: error });
    }
    throw error;
  }
  return parseConfig(text);
}

async function writeConfig(filePath: string, config: DaemonConfig): Promise<void> {
  const text = `${JSON.stringify({ port: config.port }, null, 2)}\n`;
  const temporary = `${filePath}.tmp`;
  await writeFile(temporary, text, { mode: FILE_MODE });
  await chmod(temporary, FILE_MODE);
  await rename(temporary, filePath);
  await chmod(filePath, FILE_MODE);
}

export async function loadConfig(filePath: string, requested: number | undefined): Promise<{ readonly listenPort: number }> {
  let stored: DaemonConfig | undefined;
  try {
    stored = await readConfig(filePath);
  } catch (error) {
    if (!(error instanceof DaemonError) || error.code !== "config-missing") throw error;
  }

  if (requested === 0) {
    if (stored === undefined) await writeConfig(filePath, { port: DEFAULT_PORT });
    return { listenPort: 0 };
  }

  const listenPort = requested ?? stored?.port ?? DEFAULT_PORT;
  if (stored === undefined || stored.port !== listenPort) {
    await writeConfig(filePath, { port: listenPort });
  }
  return { listenPort };
}
