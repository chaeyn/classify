#!/usr/bin/env node
import { execFileSync, spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function git(args) {
  return execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
  }).trim();
}

function resolveChangedBase() {
  if (process.env.CLASSIFY_TEST_CHANGED) {
    return process.env.CLASSIFY_TEST_CHANGED;
  }

  const baseRef = process.env.CLASSIFY_TEST_BASE ?? "origin/main";
  try {
    git(["rev-parse", "--verify", baseRef]);
  } catch {
    console.error(
      `Missing ${baseRef}; fetching it so the merge base can be computed.`,
    );
    const remote = baseRef.includes("/")
      ? baseRef.slice(0, baseRef.indexOf("/"))
      : "origin";
    const branch = baseRef.includes("/")
      ? baseRef.slice(baseRef.indexOf("/") + 1)
      : baseRef;
    const fetch = spawnSync("git", ["fetch", "--no-tags", remote, branch], {
      cwd: root,
      stdio: "inherit",
    });
    if (fetch.status) process.exit(fetch.status ?? 1);
  }

  return git(["merge-base", "HEAD", baseRef]);
}

const since = resolveChangedBase();
console.log(`test:changed since ${since}`);

const result = spawnSync(
  process.execPath,
  [path.join(root, "scripts", "ci-test.mjs"), ...process.argv.slice(2)],
  {
    cwd: root,
    stdio: "inherit",
    env: {
      ...process.env,
      CLASSIFY_TEST_MODE: "changed",
      CLASSIFY_TEST_CHANGED: since,
    },
  },
);
process.exit(result.status ?? 1);
