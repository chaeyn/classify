import { existsSync, readFileSync } from "node:fs";
import { dataPaths } from "../../../daemon/paths.js";
import { UsageError } from "../../../daemon/errors.js";
import { callMethod } from "../../../cli/client.js";
import type { CliResult } from "../../../cli/run.js";
import { passphraseFromText, promptPassphrase, readStdin } from "../../../secrets/passphrase.js";
import { notionSecretId } from "../../../secrets/names.js";
import { openSecretStore, secretsFile } from "../../../secrets/store.js";
import { runDocumentImport } from "../core.js";
import { NOTION_API_ORIGIN } from "./client.js";
import { loadNotionReader } from "./reader.js";

const DOCUMENT_IMPORT_TIMEOUT_MS = 30_000;

const NOTION_USAGE = "usage: classify import notion --label <label> [--inventory <export.zip>] [--dry-run] [--forget]";

interface NotionImportOptions {
  readonly label: string;
  readonly dataDir: string;
  readonly env: NodeJS.ProcessEnv;
  readonly stdinText?: string;
  readonly dryRun: boolean;
  readonly forget: boolean;
  readonly inventory?: string;
  readonly now?: string;
}

export async function runNotionImport(options: NotionImportOptions): Promise<CliResult> {
  if (!validLabel(options.label)) throw new UsageError(NOTION_USAGE);
  if (options.dryRun && options.forget) throw new UsageError(NOTION_USAGE);
  if (options.forget && options.inventory !== undefined) throw new UsageError(NOTION_USAGE);
  const inventory = readInventoryFile(options.inventory);
  const origin = options.forget ? undefined : notionOrigin(options.env.CLASSIFY_NOTION_API_ORIGIN);
  const store = await openSecretStore({ filePath: secretsFile(options.dataDir), env: options.env });
  let created = false;
  try {
    const id = notionSecretId(options.label);
    if (options.forget) {
      await store.delete(id);
      return { exitCode: 0, stdout: "", stderr: "" };
    }
    let secret = await store.get(id);
    if (secret === null) {
      secret = await readSecret(options.stdinText);
      if (secret.length === 0) throw new UsageError("the integration secret is one line");
      await store.put(id, secret);
      created = true;
    }
    const reader = await loadNotionReader({
      label: options.label,
      dataDir: options.dataDir,
      secret,
      ...(origin === undefined ? {} : { origin }),
      ...(options.now === undefined ? {} : { now: options.now }),
      ...(inventory === undefined ? {} : { inventory }),
      dryRun: options.dryRun,
    });
    if (options.dryRun) {
      const counts = reader.sourceCounts();
      return {
        exitCode: 0,
        stdout: `Pages: ${String(counts.pages)}\nAttachments: ${String(counts.attachments)}\nExternal files: ${String(reader.externalFiles().length)}\ndry-run\n`,
        stderr: "",
      };
    }
    const socketPath = dataPaths(options.dataDir).socketPath;
    const result = await runDocumentImport(reader, (params) =>
      callMethod(socketPath, "document.import", params, DOCUMENT_IMPORT_TIMEOUT_MS, options.env),
    );
    const text = result.report ?? "";
    const pass = result.pass ?? "";
    const gap = text.length === 0 || text.endsWith("\n") ? "" : "\n";
    return { exitCode: pass === "PASS" ? 0 : 1, stdout: `${text}${gap}${pass}\n`, stderr: "" };
  } catch (error) {
    if (created) await store.delete(notionSecretId(options.label)).catch(() => undefined);
    throw error;
  } finally {
    await store.close();
  }
}

export function notionOrigin(value: string | undefined): string {
  const raw = value === undefined || value.trim().length === 0 ? NOTION_API_ORIGIN : value.trim();
  let url: URL;
  try {
    url = new URL(raw);
  } catch (error) {
    throw new UsageError("the Notion API origin must be an http(s) URL", { cause: error });
  }
  if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username.length > 0 || url.password.length > 0) {
    throw new UsageError("the Notion API origin must be an http(s) URL");
  }
  return url.origin;
}

function readInventoryFile(path: string | undefined): Uint8Array | undefined {
  if (path === undefined) return undefined;
  if (!existsSync(path)) throw new UsageError("the inventory file was not found");
  return new Uint8Array(readFileSync(path));
}

function validLabel(label: string): boolean {
  return label.length >= 1 && label.length <= 200 && !label.includes("\0") && !label.includes("\n") && !label.includes("\r");
}

async function readSecret(stdinText: string | undefined): Promise<string> {
  if (stdinText !== undefined) return passphraseFromText(stdinText);
  if (process.stdin.isTTY) return promptPassphrase("Integration secret: ");
  return passphraseFromText(await readStdin());
}
