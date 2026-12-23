import { MethodError } from "../protocol/errors.js";
import { CLASSIFY_AUTHOR } from "./git.js";
import { joinFrontMatter, type Note, type NoteMeta } from "./note.js";
import { inFolder } from "./rules.js";
import { countOf, type Expect, type Vault } from "./vault.js";

type ProposalKind = "merge" | "edit" | "link" | "empty" | "broken-link";

export interface Proposal {
  readonly kind: ProposalKind;
  readonly targets: readonly string[];
  readonly title: string;
  readonly body: string;
}

const PROPOSALS_PER_RUN = 20;
const TITLE_MAX = 60;
const UNSAFE_NAME = /[\\/:*?"<>|#^[\]]+/gu;

function proposalKey(kind: string, targets: readonly string[]): string {
  return [kind, ...[...targets].sort()].join("\n");
}

export function jobOwns(vault: Vault, note: Pick<NoteMeta, "path" | "version">): boolean {
  return vault.fts.writtenVersion(note.path) === note.version;
}

export class TidyWriter {
  private readonly vault: Vault;
  private readonly now: Date;
  private readonly filed: Set<string>;
  private readonly notes: string[] = [];
  private readonly proposed: string[] = [];

  constructor(vault: Vault, now: Date) {
    this.vault = vault;
    this.now = now;
    this.filed = new Set(
      vault.index
        .all()
        .filter((note) => inFolder(vault.rules.folders.review, note.path) && note.props["maru"] === "proposal")
        .map((note) => proposalKey(String(note.props["kind"]), targetsOf(note.props["target"]))),
    );
  }

  get written(): number {
    return this.notes.length;
  }

  get proposals(): number {
    return this.proposed.length;
  }

  async write(path: string, text: string, expect: Expect): Promise<Note> {
    const note = await this.vault.save(path, text, expect);
    this.vault.fts.markWritten([note]);
    this.notes.push(note.path);
    return note;
  }

  async propose(proposal: Proposal): Promise<string | null> {
    const key = proposalKey(proposal.kind, proposal.targets);
    if (this.filed.has(key) || this.proposed.length >= PROPOSALS_PER_RUN) return null;
    const props = { maru: "proposal", kind: proposal.kind, target: proposal.targets.length === 1 ? proposal.targets[0] : [...proposal.targets] };
    const text = joinFrontMatter(props, `${proposal.body.trim()}\n`);
    const name = `${this.now.toISOString().slice(0, 10)} ${shortTitle(proposal.title)}`;
    for (let copy = 1; ; copy += 1) {
      const path = `${this.vault.rules.folders.review}/${copy === 1 ? name : `${name} ${String(copy)}`}.md`;
      try {
        const note = await this.vault.save(path, text, { kind: "new" });
        this.vault.fts.markTidied([note]);
        this.filed.add(key);
        this.proposed.push(note.path);
        return note.path;
      } catch (error) {
        if (!(error instanceof MethodError && error.code === "conflict")) throw error;
      }
    }
  }

  async commit(): Promise<void> {
    const paths = [...this.notes, ...this.proposed];
    if (paths.length === 0) return;
    const proposals = this.proposed.length === 1 ? "1 proposal" : `${String(this.proposed.length)} proposals`;
    await this.vault.commit(paths, CLASSIFY_AUTHOR, `tidy: ${countOf(this.notes.length)}, ${proposals}`);
  }
}

function targetsOf(value: unknown): string[] {
  if (typeof value === "string") return [value];
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

export function shortTitle(title: string, fallback = "Proposal"): string {
  const clean = title.replace(UNSAFE_NAME, " ").replace(/\s+/gu, " ").trim().replace(/^\.+/u, "");
  const cut = clean.length > TITLE_MAX ? clean.slice(0, TITLE_MAX).trimEnd() : clean;
  return cut.length === 0 ? fallback : cut;
}
