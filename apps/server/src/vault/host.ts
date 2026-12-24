import { existsSync } from "node:fs";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { VaultStatus } from "@chaeyn/classify-protocol";
import type { FetchLike } from "../providers/types.js";
import { MethodError } from "../protocol/errors.js";
import { bringNotes, overlaps } from "./bring.js";
import { Embedder, readEmbeddings, writeEmbeddings } from "./embeddings.js";
import { initRepository, insideRepository, CLASSIFY_AUTHOR, systemGit, type RunGit } from "./git.js";
import type { QueryRewriter } from "./rewrite.js";
import { lastRun } from "./runs.js";
import { Vault } from "./vault.js";

const VAULT_SETTING = "vault.path";
const DEFAULT_VAULT_NAME = "Classify Vault";

interface VaultHostOptions {
  readonly db: DatabaseSync;
  readonly dataDir: string;
  readonly home?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly git?: RunGit;
  readonly log?: (message: string) => void;
  readonly watch?: boolean;
  readonly fetch?: FetchLike;
  readonly rewrite?: QueryRewriter;
  readonly onSwitch?: (previous: Vault | null, next: Vault) => Promise<void>;
}

const README = `# Classify Vault

This folder holds the notes that you and your Classify bots write. Every note is a plain Markdown file.

- Open this folder in Obsidian to read and edit the notes there too.
- Each bot keeps its memory under \`Maru/<bot name>/\`.
- Every change a bot makes is a git commit, so it can be reverted.
`;

const GITIGNORE = `.trash/
.obsidian/workspace*.json
`;

function defaultVaultPath(options: { readonly dataDir: string; readonly home?: string; readonly env?: NodeJS.ProcessEnv }): string {
  const env = options.env ?? process.env;
  const override = env["MARU_VAULT"];
  if (override !== undefined && override.length > 0 && isAbsolute(override)) return resolve(override);
  if (options.home !== undefined) return join(options.home, DEFAULT_VAULT_NAME);
  if (env["CLASSIFY_VAULT_GUARD"] === "1") return join(options.dataDir, DEFAULT_VAULT_NAME);
  return join(homedir(), DEFAULT_VAULT_NAME);
}

export function readVaultSetting(db: DatabaseSync): string | null {
  const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(VAULT_SETTING) as { value?: unknown } | undefined;
  if (row === undefined || typeof row.value !== "string") return null;
  try {
    const parsed: unknown = JSON.parse(row.value);
    return typeof parsed === "string" && isAbsolute(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function writeVaultSetting(db: DatabaseSync, path: string): void {
  db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(
    VAULT_SETTING,
    JSON.stringify(path),
  );
}

export class VaultHost {
  private vault: Vault | null = null;
  private opening: Promise<Vault> | null = null;
  private readonly git: RunGit;
  private gitWorks: boolean | null = null;
  private readonly embedder: Embedder;

  private readonly options: VaultHostOptions;

  constructor(options: VaultHostOptions) {
    this.options = options;
    this.git = options.git ?? systemGit(options.env);
    this.embedder = new Embedder(options.fetch ?? globalThis.fetch);
  }

  current(): Promise<Vault> {
    if (this.vault !== null) return Promise.resolve(this.vault);
    if (this.opening === null) {
      this.opening = this.openConfigured().finally(() => {
        this.opening = null;
      });
    }
    return this.opening;
  }

  async status(): Promise<VaultStatus> {
    return this.statusOf(await this.current());
  }

  async embeddings(url: string | null, model: string | null): Promise<VaultStatus> {
    writeEmbeddings(this.options.db, url, model);
    const vault = await this.current();
    void this.refreshVectors().catch((error: unknown) => {
      this.options.log?.(`vault embeddings: ${error instanceof Error ? error.message : String(error)}`);
    });
    return this.statusOf(vault);
  }

  async refreshVectors(): Promise<number> {
    const vault = await this.current();
    return vault.vectors === null ? 0 : vault.vectors.refresh(vault);
  }

  async use(path: string, initGit: boolean, bring = false): Promise<VaultStatus> {
    if (!isAbsolute(path)) throw new MethodError("invalid_params", "the vault path must be absolute");
    const folder = resolve(path);
    const info = await stat(folder).catch(() => null);
    if (info === null) throw new MethodError("not_found", "the folder does not exist");
    if (!info.isDirectory()) throw new MethodError("invalid_params", "the vault path is not a folder");
    const previous = this.vault ?? (await this.current().catch(() => null));
    const bringFrom = bring && previous !== null && previous.root !== folder ? previous.root : null;
    if (bringFrom !== null && overlaps(bringFrom, folder)) {
      throw new MethodError("invalid_params", "the new vault folder and the current one must not contain each other");
    }
    const usesGit = await this.gitAvailable();
    if (usesGit && !(await insideRepository(this.git, folder))) {
      if (!initGit) {
        throw new MethodError("conflict", "the folder is not a git repository; confirm to let Classify create one");
      }
      if (!(await initRepository(this.git, folder))) throw new MethodError("internal", "git could not create a repository");
    }
    const brought = bringFrom === null ? null : await bringNotes(bringFrom, folder);
    const next = await this.openAt(folder, usesGit);
    if (brought !== null && bringFrom !== null) {
      const paths = [...brought.copied, ...brought.renamed];
      await next.commit(paths, CLASSIFY_AUTHOR, `bring notes from ${basename(bringFrom)}`);
      this.options.log?.(`vault bring: ${String(brought.copied.length)} copied, ${String(brought.renamed.length)} kept as a second copy, ${String(brought.unchanged)} already there`);
    }
    writeVaultSetting(this.options.db, next.root);
    this.vault = next;
    await previous?.close();
    await this.options.onSwitch?.(previous, next);
    return this.statusOf(next);
  }

  private async statusOf(vault: Vault): Promise<VaultStatus> {
    const base = { path: vault.root, git: vault.git, notes: vault.index.size };
    const run = lastRun(this.options.db, vault.root);
    const server = readEmbeddings(this.options.db);
    const embeddings =
      server === null
        ? {}
        : { embeddings: { url: server.url, local: server.local, answering: await this.embedder.answering(server), ...(server.model === null ? {} : { model: server.model }) } };
    if (run === null) return { ...base, ...embeddings };
    const { error, ...rest } = run;
    return { ...base, lastRun: error === null ? rest : { ...rest, error: error.slice(0, 2000) }, ...embeddings };
  }

  async close(): Promise<void> {
    const vault = this.vault ?? (this.opening === null ? null : await this.opening.catch(() => null));
    this.vault = null;
    await vault?.close();
  }

  private async openConfigured(): Promise<Vault> {
    const configured = readVaultSetting(this.options.db);
    const folder = configured ?? defaultVaultPath(this.options);
    const usesGit = await this.gitAvailable();
    if (configured !== null && !existsSync(folder)) {
      throw new MethodError("unavailable", "the vault folder is missing; bring it back or run classify vault use <folder>");
    }
    if (!existsSync(folder)) await this.create(folder, usesGit);
    else if (configured === null && usesGit && !(await insideRepository(this.git, folder))) {
      await initRepository(this.git, folder);
    }
    const vault = await this.openAt(folder, usesGit && (await insideRepository(this.git, folder)));
    if (configured === null) writeVaultSetting(this.options.db, vault.root);
    this.vault = vault;
    await this.options.onSwitch?.(null, vault);
    return vault;
  }

  private async openAt(folder: string, git: boolean): Promise<Vault> {
    if (git) await this.excludeTrash(folder);
    const vault = await Vault.open({
      root: folder,
      db: this.options.db,
      git: git ? this.git : null,
      embedder: this.embedder,
      ...(this.options.rewrite === undefined ? {} : { rewrite: this.options.rewrite }),
      ...(this.options.log === undefined ? {} : { log: this.options.log }),
    });
    await vault.seedLayout(CLASSIFY_AUTHOR);
    if (this.options.watch !== false) vault.watch();
    return vault;
  }

  private async create(folder: string, git: boolean): Promise<void> {
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, "README.md"), README, { encoding: "utf8", flag: "wx" }).catch(() => undefined);
    await writeFile(join(folder, ".gitignore"), GITIGNORE, { encoding: "utf8", flag: "wx" }).catch(() => undefined);
    if (git) await initRepository(this.git, folder);
  }

  private async excludeTrash(folder: string): Promise<void> {
    const located = await this.git(folder, ["rev-parse", "--git-path", "info/exclude"]);
    if (!located.ok) return;
    const file = resolve(folder, located.stdout.trim());
    const current = await readFile(file, "utf8").catch(() => "");
    if (current.split(/\r?\n/u).includes(".trash/")) return;
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, `${current.length === 0 || current.endsWith("\n") ? current : `${current}\n`}.trash/\n`, "utf8");
  }

  private async gitAvailable(): Promise<boolean> {
    if (this.gitWorks === null) this.gitWorks = (await this.git(this.options.dataDir, ["--version"])).ok;
    return this.gitWorks;
  }
}
