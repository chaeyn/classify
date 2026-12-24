import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { argvStaysContained, execPlan, hostPathInside, parsePublishedPort, runArgs } from "./plan.js";

describe("desktop container plan", () => {
  it("publishes loopback only and mounts the home volume plus the share", () => {
    const args = runArgs({
      botId: "Bot.One",
      shareHost: "/tmp/classify-data/bots/Bot.One/desktop-share",
      network: "open",
    });
    expect(argvStaysContained(args)).toBe(true);
    expect(args).toContain("127.0.0.1:0:6080");
    expect(args).toContain("--network");
    expect(args).toContain("bridge");
    expect(args).toContain("maru-desktop-home-bot.one:/home/desktop");
    expect(args).toContain("/tmp/classify-data/bots/Bot.One/desktop-share:/home/desktop/share");
    expect(args.join(" ")).not.toContain("docker.sock");
    expect(args).not.toContain("--privileged");
  });

  it("can restrict the container network", () => {
    const args = runArgs({ botId: "bot-1", shareHost: "/tmp/share", network: "restricted" });
    expect(args).toContain("none");
    expect(argvStaysContained(args)).toBe(true);
  });

  it("keeps typed text, including Hangul, on stdin", () => {
    const plan = execPlan("maru-desktop-bot-1", "type", { text: "한글" });
    expect(plan.args).toEqual(["exec", "-i", "maru-desktop-bot-1", "/opt/maru/desktop-call"]);
    expect(plan.args.join(" ")).not.toContain("한글");
    expect(plan.stdin).toContain("한글");
  });

  it("rejects a path that escapes the bot folder", () => {
    expect(hostPathInside("/tmp/bots/bot-1", "../secret")).toBeNull();
    expect(hostPathInside("/tmp/bots/bot-1", "report.txt")).toBe("/tmp/bots/bot-1/report.txt");
    expect(parsePublishedPort("127.0.0.1:6080\n")).toBe(6080);
    expect(parsePublishedPort("0.0.0.0:6080\n")).toBeNull();
  });
});

describe("desktop coverage script", () => {
  it("records the pre-check families", () => {
    const script = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "../../../../images/classify-desktop/coverage.mjs"),
      "utf8",
    );
    for (const family of ["GTK", "Qt", "Chromium", "LibreOffice", "Electron"]) {
      expect(script).toContain(family);
    }
    expect(script).toContain("1.3.1");
  });
});
