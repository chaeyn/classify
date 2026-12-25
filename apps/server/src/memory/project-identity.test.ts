import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  hashGitRemoteUrl,
  normalizeGitRemoteUrl,
  parseProjectId,
  resolveProjectIdentity,
} from "./project-identity.js";

const dirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "classify-project-id-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("project identity resolver", () => {
  it("normalizes git remote URLs across protocols, credentials, case, and .git suffix", () => {
    const variants = [
      "https://github.com/example/classify.git",
      "https://github.com/example/classify",
      "https://user:secret-token@github.com/example/classify.git",
      "http://GitHub.COM/Example/Classify.git/",
      "git@github.com:example/classify.git",
      "ssh://git@github.com/example/classify.git",
      "ssh://git@github.com:22/example/classify",
      "git://github.com/example/classify.git",
    ];
    for (const variant of variants) {
      expect(normalizeGitRemoteUrl(variant)).toBe("github.com/example/classify");
    }
    const hashes = new Set(variants.map((variant) => hashGitRemoteUrl(variant)));
    expect(hashes.size).toBe(1);
    expect([...hashes][0]).toMatch(/^repo:[0-9a-f]{32}$/);
  });

  it("keeps non-default ports distinct when normalizing remote URLs", () => {
    expect(normalizeGitRemoteUrl("ssh://git@git.example.com:2222/team/app.git")).toBe(
      "git.example.com:2222/team/app",
    );
    expect(hashGitRemoteUrl("ssh://git@git.example.com:2222/team/app.git")).not.toBe(
      hashGitRemoteUrl("https://git.example.com/team/app.git"),
    );
  });

  it("resolves a normal git repository via origin remote from root and nested directories", () => {
    const root = makeTempDir();
    const repo = join(root, "my-app");
    const nested = join(repo, "packages", "core");
    mkdirSync(join(repo, ".git"), { recursive: true });
    mkdirSync(nested, { recursive: true });
    writeFileSync(
      join(repo, ".git", "config"),
      ['[core]', '  bare = false', '[remote "origin"]', '  url = https://user:pw@github.com/example/my-app.git'].join(
        "\n",
      ),
    );

    const fromRoot = resolveProjectIdentity(repo);
    const fromNested = resolveProjectIdentity(nested);
    const expected = hashGitRemoteUrl("git@github.com:example/my-app.git");

    expect(fromRoot).toEqual({
      status: "resolved",
      projectRef: expected,
      source: "git_origin",
      repoRoot: repo,
    });
    expect(fromNested).toEqual(fromRoot);
  });

  it("resolves a linked worktree to the same repo identity via commondir", () => {
    const root = makeTempDir();
    const mainRepo = join(root, "main-checkout");
    const worktreeDir = join(root, "wt-feature");
    const wtGitDir = join(mainRepo, ".git", "worktrees", "wt-feature");

    mkdirSync(wtGitDir, { recursive: true });
    mkdirSync(join(worktreeDir, "src"), { recursive: true });

    writeFileSync(
      join(mainRepo, ".git", "config"),
      ['[remote "origin"]', '  url = git@github.com:example/classify.git'].join("\n"),
    );
    writeFileSync(join(wtGitDir, "commondir"), "../..\n");
    writeFileSync(join(worktreeDir, ".git"), `gitdir: ${wtGitDir}\n`);

    const mainResult = resolveProjectIdentity(mainRepo);
    const wtResult = resolveProjectIdentity(join(worktreeDir, "src"));

    expect(mainResult.status).toBe("resolved");
    expect(wtResult.status).toBe("resolved");
    expect(wtResult.projectRef).toBe(mainResult.projectRef);
    expect(wtResult.repoRoot).toBe(worktreeDir);
  });

  it("prefers a valid .classify/project-id over git remotes and ignores invalid tokens", () => {
    const root = makeTempDir();
    const repo = join(root, "repo-with-id");
    mkdirSync(join(repo, ".git"), { recursive: true });
    mkdirSync(join(repo, ".classify"), { recursive: true });
    writeFileSync(
      join(repo, ".git", "config"),
      ['[remote "origin"]', '  url = https://github.com/example/classify.git'].join("\n"),
    );

    const explicit = "prj:0123456789abcdef0123456789abcdef";
    writeFileSync(join(repo, ".classify", "project-id"), "prj:0123456789ABCDEF0123456789ABCDEF\n");

    expect(resolveProjectIdentity(repo)).toEqual({
      status: "resolved",
      projectRef: explicit,
      source: "file",
      repoRoot: repo,
    });

    writeFileSync(join(repo, ".classify", "project-id"), "not-a-valid-id\n");
    const fallback = resolveProjectIdentity(repo);
    expect(fallback.status).toBe("resolved");
    expect(fallback.projectRef).toBe(hashGitRemoteUrl("https://github.com/example/classify.git"));
    expect(parseProjectId("prj:short")).toBeNull();
  });

  it("resolves .classify/project-id even outside a git repository", () => {
    const dir = makeTempDir();
    mkdirSync(join(dir, ".classify"), { recursive: true });
    const explicit = "prj:fedcba9876543210fedcba9876543210";
    writeFileSync(join(dir, ".classify", "project-id"), `${explicit}\n`);

    expect(resolveProjectIdentity(dir)).toEqual({
      status: "resolved",
      projectRef: explicit,
      source: "file",
      repoRoot: dir,
    });
  });

  it("returns ambiguous_remote for conflicting remotes without origin and never falls back to basename", () => {
    const root = makeTempDir();
    const repo = join(root, "same-basename-repo");
    mkdirSync(join(repo, ".git"), { recursive: true });
    writeFileSync(
      join(repo, ".git", "config"),
      [
        '[remote "upstream"]',
        '  url = https://github.com/org-a/app.git',
        '[remote "fork"]',
        '  url = https://github.com/org-b/app.git',
      ].join("\n"),
    );

    const result = resolveProjectIdentity(repo);
    expect(result).toEqual({
      status: "ambiguous_remote",
      projectRef: null,
      repoRoot: repo,
      remotes: ["fork", "upstream"],
    });
  });

  it("returns ambiguous_remote for a git repo with no remotes and never falls back to basename", () => {
    const root = makeTempDir();
    const repo = join(root, "local-only-repo");
    mkdirSync(join(repo, ".git"), { recursive: true });
    writeFileSync(join(repo, ".git", "config"), "[core]\n  bare = false\n");

    const result = resolveProjectIdentity(repo);
    expect(result).toEqual({
      status: "ambiguous_remote",
      projectRef: null,
      repoRoot: repo,
      remotes: [],
    });
  });

  it("returns outside_repo when no git repository or .classify/project-id exists", () => {
    const dir = makeTempDir();
    const nested = join(dir, "plain-folder", "sub");
    mkdirSync(nested, { recursive: true });

    expect(resolveProjectIdentity(nested)).toEqual({
      status: "outside_repo",
      projectRef: null,
      repoRoot: null,
    });
  });
});
