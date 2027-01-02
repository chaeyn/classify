#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/**
 * @typedef {"static" | "test" | "build"} Group
 * @typedef {{ group: Group, title: string, command: string, args: string[], missingMessage?: string }} Step
 */

/** @type {Group[]} */
const groups = ["static", "test", "build"];

const shellScripts = readdirSync(path.join(root, "scripts"))
  .filter((name) => name.endsWith(".sh"))
  .map((name) => path.join("scripts", name))
  .sort();

const markdownlintCli = path.join(root, "node_modules", "markdownlint-cli2", "markdownlint-cli2-bin.mjs");

/** @type {Step[]} */
const steps = [
  {
    group: "static",
    title: "shellcheck scripts/*.sh",
    command: "shellcheck",
    args: shellScripts,
    missingMessage:
      "skip: shellcheck not installed (CI uses v0.10.0; cloud-agent-setup.sh installs it on Cursor VMs)",
  },
  {
    group: "static",
    title: "actionlint",
    command: "actionlint",
    args: [],
    missingMessage:
      "skip: actionlint not installed (CI uses v1.7.12; cloud-agent-setup.sh installs it on Cursor VMs)",
  },
  {
    group: "static",
    title: "markdownlint",
    command: process.execPath,
    args: [
      markdownlintCli,
      "--config",
      ".markdownlint.jsonc",
      "**/*.md",
      "#**/node_modules",
      "#CHANGELOG.md",
      "#.ui-audit",
      "#.claude/skills/animate/**",
      "#skills/{obsidian-*,json-canvas,defuddle,knap}/**",
      "#vendor/pstack/**",
      "#vendor/pstack-dsh/**",
    ],
  },
  { group: "static", title: "notices:check", command: "npm", args: ["run", "notices:check"] },
  { group: "static", title: "check:case-collisions", command: "npm", args: ["run", "check:case-collisions"] },
  { group: "static", title: "check:repo-rules", command: "npm", args: ["run", "check:repo-rules"] },
  { group: "static", title: "knip (unused files and exports)", command: "npm", args: ["run", "knip"] },
  { group: "static", title: "build:deps", command: "npm", args: ["run", "build:deps"] },
  { group: "static", title: "lint", command: "npm", args: ["run", "lint"] },
  { group: "static", title: "typecheck", command: "npm", args: ["run", "typecheck"] },
  { group: "test", title: "test:changed", command: "npm", args: ["run", "test:changed"] },
  { group: "build", title: "build", command: "npm", args: ["run", "build"] },
];

const selected = process.argv.slice(2);
const unknown = selected.filter((name) => !groups.includes(/** @type {Group} */ (name)));
if (unknown.length > 0) {
  console.error(`Unknown check group: ${unknown.join(", ")} (known: ${groups.join(", ")})`);
  process.exit(2);
}

for (const step of steps) {
  if (selected.length > 0 && !selected.includes(step.group)) continue;
  console.log(`\n==> ${step.title}`);
  if (step.missingMessage) {
    const probe = spawnSync("sh", ["-c", `command -v ${step.command}`], { encoding: "utf8" });
    if (probe.status !== 0) {
      console.log(step.missingMessage);
      continue;
    }
  }
  const result = spawnSync(step.command, step.args, {
    cwd: root,
    stdio: "inherit",
    env: process.env,
    shell: false,
  });
  if (result.status) {
    console.error(`\ncheck failed at: ${step.title}`);
    process.exit(result.status ?? 1);
  }
}

console.log("\ncheck passed");
