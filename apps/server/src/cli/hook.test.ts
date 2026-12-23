import { describe, expect, it } from "vitest";
import { METHOD_NAMES, CLASSIFY_COMMANDS } from "@chaeyn/classify-protocol";
import { UsageError } from "../daemon/errors.js";
import { parseArgs, USAGE } from "./run.js";

describe("classify hook", () => {
  it("parses ls, add, set, and rm", () => {
    expect(parseArgs(["hook", "ls"])).toEqual({ command: "hook", hook: { action: "ls" } });
    expect(parseArgs(["hook", "ls", "--bot", "bot-1"])).toEqual({ command: "hook", hook: { action: "ls", bot: "bot-1" } });
    expect(
      parseArgs([
        "hook",
        "add",
        "--bot",
        "bot-1",
        "--name",
        "Pull requests",
        "--kind=github",
        "--prompt",
        "Review the pull request",
        "--event",
        "pull_request.opened",
        "--event",
        "issue_comment.created",
        "--id",
        "hook-1",
        "--enabled",
        "false",
      ]),
    ).toEqual({
      command: "hook",
      hook: {
        action: "add",
        id: "hook-1",
        bot: "bot-1",
        name: "Pull requests",
        kind: "github",
        prompt: "Review the pull request",
        events: ["pull_request.opened", "issue_comment.created"],
        enabled: false,
        secretStdin: false,
      },
    });
    expect(parseArgs(["hook", "add", "--bot", "bot-1", "--name", "Mentions", "--kind", "slack", "--prompt", "Read", "--secret-stdin"])).toEqual({
      command: "hook",
      hook: { action: "add", bot: "bot-1", name: "Mentions", kind: "slack", prompt: "Read", secretStdin: true },
    });
    expect(parseArgs(["hook", "set", "hook-1", "--prompt", "Read the comment", "--enabled", "true", "--event", "issue_comment"])).toEqual({
      command: "hook",
      hook: { action: "set", id: "hook-1", prompt: "Read the comment", enabled: true, events: ["issue_comment"] },
    });
    expect(parseArgs(["hook", "set", "hook-1", "--all-events", "--name", "Everything"])).toEqual({
      command: "hook",
      hook: { action: "set", id: "hook-1", name: "Everything", events: [] },
    });
    expect(parseArgs(["hook", "set", "hook-1"])).toEqual({ command: "hook", hook: { action: "set", id: "hook-1" } });
    expect(parseArgs(["hook", "rm", "hook-1"])).toEqual({ command: "hook", hook: { action: "rm", id: "hook-1" } });
  });

  it("never takes a secret as an argument and keeps a hook's kind", () => {
    const refused: readonly (readonly string[])[] = [
      ["hook"],
      ["hook", "run", "hook-1"],
      ["hook", "ls", "hook-1"],
      ["hook", "ls", "--kind", "github"],
      ["hook", "add", "--bot", "bot-1", "--name", "N", "--prompt", "P"],
      ["hook", "add", "--bot", "bot-1", "--name", "N", "--kind", "linear", "--prompt", "P"],
      ["hook", "add", "--bot", "bot-1", "--name", "N", "--kind", "slack", "--prompt", "P"],
      ["hook", "add", "--bot", "bot-1", "--name", "N", "--kind", "github", "--prompt", "P", "--secret-stdin"],
      ["hook", "add", "--bot", "bot-1", "--name", "N", "--kind", "github", "--prompt", "P", "--secret", "0123456789abcdef"],
      ["hook", "add", "--bot", "bot-1", "--name", "N", "--kind", "github", "--prompt", "P", "--all-events"],
      ["hook", "add", "--bot", "bot-1", "--name", "N", "--kind", "github", "--prompt", "P", "--event", "push", "--event", "push"],
      ["hook", "add", "--bot", "bot-1", "--name", "N", "--kind", "github", "--prompt", "P", "extra"],
      ["hook", "set"],
      ["hook", "set", "hook-1", "hook-2"],
      ["hook", "set", "hook-1", "--kind", "slack"],
      ["hook", "set", "hook-1", "--bot", "bot-2"],
      ["hook", "set", "hook-1", "--id", "hook-2"],
      ["hook", "set", "hook-1", "--secret-stdin"],
      ["hook", "set", "hook-1", "--all-events", "--event", "push"],
      ["hook", "set", "hook-1", "--enabled", "yes"],
      ["hook", "rm"],
      ["hook", "rm", "hook-1", "--force"],
    ];
    for (const argv of refused) expect(() => parseArgs(argv), argv.join(" ")).toThrow(UsageError);
  });

  it("lists the commands in the usage text and gives every hook method a command", () => {
    for (const line of ["hook ls [--bot <id>]", "hook add --bot <id>", "hook set <id>", "hook rm <id>"]) {
      expect(USAGE).toContain(line);
    }
    const methods = METHOD_NAMES.filter((method) => method.startsWith("hook."));
    expect(methods).toEqual(["hook.list", "hook.create", "hook.update", "hook.delete"]);
    for (const method of methods) expect(CLASSIFY_COMMANDS.some((entry) => entry.method === method)).toBe(true);
  });
});
