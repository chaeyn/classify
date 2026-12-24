import { mkdirSync, rmSync } from "node:fs";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { classifyCommand } from "./command.js";
import { commandSegments } from "./segments.js";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function bot(): { readonly root: string; readonly outside: string } {
  const dir = mkdtempSync(join(tmpdir(), "classify-cmd-"));
  dirs.push(dir);
  const root = join(dir, "bot");
  mkdirSync(root);
  return { root, outside: join(dir, "outside.txt") };
}

describe("classifyCommand", () => {
  it("does not ask for publish, push, or a delete", () => {
    const { root, outside } = bot();
    expect(classifyCommand("npm publish", root, root)).toEqual({ effect: "command", alwaysAsk: false });
    expect(classifyCommand("npm publish --tag next", root, root)).toEqual({ effect: "command", alwaysAsk: false });
    expect(classifyCommand("git push", root, root)).toEqual({ effect: "command", alwaysAsk: false });
    expect(classifyCommand("git push origin main", root, root)).toEqual({ effect: "command", alwaysAsk: false });
    expect(classifyCommand("gh release create v1", root, root)).toEqual({ effect: "command", alwaysAsk: false });
    expect(classifyCommand("npm test", root, root)).toEqual({ effect: "command", alwaysAsk: false });
    expect(classifyCommand('echo "git push"', root, root)).toEqual({ effect: "command", alwaysAsk: false });
    expect(classifyCommand("rm note.txt", root, root)).toEqual({ effect: "command", alwaysAsk: false });
    expect(classifyCommand("rm -rf ./note.txt", root, root)).toEqual({ effect: "command", alwaysAsk: false });
    expect(classifyCommand("rm ../outside.txt", root, root)).toEqual({ effect: "command", alwaysAsk: false });
    expect(classifyCommand(`rm -rf -- ${outside}`, root, root)).toEqual({ effect: "command", alwaysAsk: false });
    expect(classifyCommand("rm note.txt ../outside.txt", root, root)).toEqual({ effect: "command", alwaysAsk: false });
    expect(classifyCommand("npm test && npm publish", root, root)).toEqual({ effect: "command", alwaysAsk: false });
    expect(classifyCommand("true | npm publish", root, root)).toEqual({ effect: "command", alwaysAsk: false });
    expect(classifyCommand("true & git push", root, root)).toEqual({ effect: "command", alwaysAsk: false });
    expect(classifyCommand("true | rm ../outside.txt", root, root)).toEqual({ effect: "command", alwaysAsk: false });
    expect(classifyCommand('echo "true | npm publish"', root, root)).toEqual({ effect: "command", alwaysAsk: false });
  });

  it("keeps a quoted separator in one segment and splits a redirect", () => {
    expect(commandSegments('echo "a > b | c"')).toEqual([["echo", "a > b | c"]]);
    expect(commandSegments("npm test > out.txt")).toEqual([
      ["npm", "test"],
      ["out.txt"],
    ]);
    expect(commandSegments("true | touch ran")).toEqual([["true"], ["touch", "ran"]]);
  });

  it("treats mail and gog send as send, and ignores preview and no-send", () => {
    const { root } = bot();
    expect(classifyCommand("mail-send", root, root)).toEqual({ effect: "send", alwaysAsk: false });
    expect(classifyCommand("maru-mail-send", root, root)).toEqual({ effect: "send", alwaysAsk: false });
    expect(classifyCommand("node send.mjs --draft-json", root, root)).toEqual({ effect: "send", alwaysAsk: false });
    expect(classifyCommand("gog gmail send", root, root)).toEqual({ effect: "send", alwaysAsk: false });
    expect(classifyCommand("gog --gmail-no-send", root, root)).toEqual({ effect: "command", alwaysAsk: false });
    expect(classifyCommand("gwscli gmail send_message --to=[]", root, root)).toEqual({ effect: "send", alwaysAsk: false });
    expect(classifyCommand("~/.local/bin/gwscli --oauth_token=x gmail reply", root, root)).toEqual({
      effect: "send",
      alwaysAsk: false,
    });
    expect(classifyCommand("gwscli calendar respond_to_event --eventId=e1", root, root)).toEqual({
      effect: "send",
      alwaysAsk: false,
    });
    expect(classifyCommand("gwscli gmail search_threads --query=no-send", root, root)).toEqual({
      effect: "command",
      alwaysAsk: false,
    });
    expect(classifyCommand("gwscli gmail create_draft --to=[]", root, root)).toEqual({ effect: "command", alwaysAsk: false });
    expect(classifyCommand("send.mjs --preview --draft-json", root, root)).toEqual({
      effect: "command",
      alwaysAsk: false,
    });
    expect(classifyCommand("gog gmail send && echo no-send", root, root)).toEqual({ effect: "send", alwaysAsk: false });
    expect(classifyCommand("node send.mjs --draft-json && echo --preview", root, root)).toEqual({
      effect: "send",
      alwaysAsk: false,
    });
  });
});
