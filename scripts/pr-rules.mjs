#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * @typedef {{ title: string, body: string, labels: readonly string[], bot: boolean }} PullRequest
 */

const TYPES = ["feat", "fix", "perf", "revert", "refactor", "test", "docs", "style", "ci", "build", "chore"];
const TITLE = new RegExp(`^(${TYPES.join("|")})(\\([a-z0-9][a-z0-9-]*\\))?!?: \\S`);
const RELEASE = /^chore(\([a-z0-9-]+\))?: release \d/;
const ISSUE_LINK = /\b(Closes|Fixes|Resolves|Part of) #\d+/i;
const LABEL_KINDS = ["type", "area", "priority"];
const HANGUL = /[\u1100-\u11ff\u3130-\u318f\uac00-\ud7af]/;
const IMAGE = /\.(png|jpe?g|gif|webp|avif|bmp|tiff?|heic|ico|svg)$/i;

/** @param {PullRequest} pr */
export function pullRequestProblems(pr) {
  if (pr.bot || RELEASE.test(pr.title)) return [];
  const problems = [];
  if (!TITLE.test(pr.title)) {
    problems.push(`title "${pr.title}" is not a Conventional Commit: type(scope): summary, with type one of ${TYPES.join(", ")}`);
  }
  if (!ISSUE_LINK.test(pr.body)) problems.push("body links no issue: add `Closes #N` (or `Part of #N`)");
  for (const kind of LABEL_KINDS) {
    if (!pr.labels.some((label) => label.startsWith(`${kind}:`))) problems.push(`no ${kind}:* label on the PR`);
  }
  if (HANGUL.test(pr.title) || HANGUL.test(pr.body)) problems.push("title and body must be English");
  return problems;
}

/** @param {readonly string[]} files */
export function imageOnlyProblems(files) {
  if (files.length === 0 || !files.every((file) => IMAGE.test(file))) return [];
  return [`the branch changes only images (${files.length}); put screenshots in a secret gist or attach them to the PR`];
}

function changedFiles(baseRef) {
  const result = spawnSync("git", ["diff", "--name-only", `${baseRef}...HEAD`], { encoding: "utf8" });
  if (result.status !== 0) throw new Error(`git diff against ${baseRef} failed: ${result.stderr.trim()}`);
  return result.stdout.split("\n").filter(Boolean);
}

/** @param {string} route @param {RequestInit} [init] */
export async function githubApi(route, init = {}) {
  const response = await fetch(`${process.env.GITHUB_API_URL ?? "https://api.github.com"}${route}`, {
    ...init,
    headers: {
      accept: "application/vnd.github+json",
      authorization: `Bearer ${process.env.GITHUB_TOKEN ?? ""}`,
      "x-github-api-version": "2022-11-28",
    },
  });
  if (!response.ok) throw new Error(`GitHub ${init.method ?? "GET"} ${route} failed: ${response.status}`);
  return response.json();
}

/** @param {string} route */
export async function githubPages(route) {
  const items = [];
  for (let page = 1; ; page += 1) {
    const batch = await githubApi(`${route}?per_page=100&page=${page}`);
    items.push(...batch);
    if (batch.length < 100) return items;
  }
}

export function pullRequestFromEvent() {
  return JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH ?? "", "utf8")).pull_request;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const event = pullRequestFromEvent();
  const problems = [];
  if (event) {
    const repo = process.env.GITHUB_REPOSITORY ?? "";
    const raw = await githubApi(`/repos/${repo}/pulls/${event.number}`);
    problems.push(...pullRequestProblems({
      title: raw.title ?? "",
      body: raw.body ?? "",
      labels: raw.labels.map((label) => label.name),
      bot: raw.user?.type === "Bot",
    }));
    const files = await githubPages(`/repos/${repo}/pulls/${event.number}/files`);
    problems.push(...imageOnlyProblems(files.map((file) => file.filename)));
  } else {
    problems.push(...imageOnlyProblems(changedFiles(process.env.CLASSIFY_PR_BASE ?? "origin/main")));
  }
  for (const problem of problems) console.error(problem);
  if (problems.length > 0) process.exit(1);
  console.log("pull request rules passed");
}
