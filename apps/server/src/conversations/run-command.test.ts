import { describe, expect, it } from "vitest";
import { run } from "../cli/run.js";
import {
  COMMAND_TOO_LONG,
  NEEDS_RUN,
  NOT_CLASSIFY,
  NOT_PROGRAM,
  ONE_LINE,
  RUN_OUTPUT_MAX,
  UNMATCHED_QUOTE,
  commandArgv,
  isClassifyCommand,
  presentOutput,
  prepareRun,
  runBindingOf,
  runText,
} from "./run-command.js";

const COMMAND = 'maru profile write --text "Likes tea"';

describe("run command", () => {
  it("keeps a quoted argument as one token and binds the exact command", () => {
    expect(commandArgv(COMMAND)).toEqual(["maru", "profile", "write", "--text", "Likes tea"]);
    const prepared = prepareRun(`  ${COMMAND}  `, "  Save a preference  ");
    expect(prepared.command).toBe(COMMAND);
    expect(prepared.reason).toBe("Save a preference");
    expect(prepared.binding).toBe(runBindingOf(COMMAND));
    expect(prepared.binding).toMatch(/^[0-9a-f]{64}$/);
    expect(runBindingOf("maru profile read")).not.toBe(prepared.binding);
    expect(runText(prepared.reason, prepared.command)).toBe(`Save a preference\n\n${COMMAND}`);
  });

  it("accepts any program on a card, and tells a classify or maru command apart", () => {
    const prepared = prepareRun("crontab -l", "Show the scheduled jobs");
    expect(prepared.command).toBe("crontab -l");
    expect(prepared.binding).toBe(runBindingOf("crontab -l"));
    expect(isClassifyCommand(COMMAND)).toBe(true);
    expect(isClassifyCommand("classify profile write --text hi")).toBe(true);
    expect(isClassifyCommand("crontab -l")).toBe(false);
    expect(isClassifyCommand("maru")).toBe(false);
    expect(isClassifyCommand("classify")).toBe(false);
    expect(isClassifyCommand("maruish status")).toBe(false);
    expect(isClassifyCommand("classifish status")).toBe(false);
  });

  it("keeps the classify command name and arguments when posted on a card", () => {
    const command = 'classify profile write --text "Likes tea"';
    expect(commandArgv(command)).toEqual(["classify", "profile", "write", "--text", "Likes tea"]);
    const prepared = prepareRun(command, "Save a preference");
    expect(prepared.command).toBe(command);
    expect(prepared.binding).toBe(runBindingOf(command));
    expect(runBindingOf(command)).not.toBe(runBindingOf(COMMAND));
  });

  it("refuses shell operators, an unmatched quote, and a non-maru command run in process", () => {
    expect(() => commandArgv("echo hi")).toThrow(NOT_CLASSIFY);
    expect(() => prepareRun("maru profile write --text hi; rm", "tidy")).toThrow(NOT_PROGRAM);
    expect(() => prepareRun("crontab -l | grep backup", "find it")).toThrow(NOT_PROGRAM);
    expect(() => prepareRun("echo $HOME", "show it")).toThrow(NOT_PROGRAM);
    expect(() => commandArgv('maru profile write --text "Likes tea')).toThrow(UNMATCHED_QUOTE);
    expect(() => commandArgv(`maru ${"x".repeat(5000)}`)).toThrow(COMMAND_TOO_LONG);
    expect(() => prepareRun(COMMAND, "two\nlines")).toThrow(ONE_LINE);
    expect(() => prepareRun(COMMAND, "   ")).toThrow(NEEDS_RUN);
  });

  it("redacts a secret line and trims long output", () => {
    expect(presentOutput("wrote profile\n", "")).toBe("wrote profile");
    expect(presentOutput("", "token=abc\n")).toBe("[redacted]");
    expect(presentOutput("", "")).toBe("(no output)");
    const long = `${"a".repeat(RUN_OUTPUT_MAX + 25)}\n`;
    expect(presentOutput(long, "")).toBe(`${"a".repeat(RUN_OUTPUT_MAX)}… trimmed`);
  });
});

describe("maru ask --run", () => {
  it("takes any program, and refuses shell operators before posting", async () => {
    const any = await run(["ask", "--run", "crontab -l", "Show the scheduled jobs"], { env: {} });
    expect(any.stderr).toBe("classify: classify ask needs a bot turn token. Run it through the classify MCP shell tool (the shell tool in the classify MCP server) instead.\n");

    const shell = await run(["ask", "--run", "maru profile write --text hi; rm", "tidy"], { env: {} });
    expect(shell.exitCode).toBe(2);
    expect(shell.stderr).toContain(NOT_PROGRAM);

    const quote = await run(["ask", "--run", 'maru profile write --text "Likes tea', "save"], { env: {} });
    expect(quote.stderr).toContain(UNMATCHED_QUOTE);

    const missing = await run(["ask", "--run", COMMAND], { env: {} });
    expect(missing.stderr).toContain(NEEDS_RUN);

    const mixed = await run(["ask", "--run", COMMAND, "--option", "Yes", "save"], { env: {} });
    expect(mixed.stderr).toContain("cannot be combined with --option");
  });
});
