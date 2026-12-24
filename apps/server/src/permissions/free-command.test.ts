import { describe, expect, it } from "vitest";
import { runsFree, type FreeCommandContext } from "./free-command.js";

const CONTEXT: FreeCommandContext = {
  cwd: "/data/bots/bot-1",
  home: "/home/user",
  secrets: "/data/secrets.enc",
};

describe("runsFree", () => {
  it.each([
    "maru send hi",
    "classify send hi",
    "classify worker ls && classify routine ls || classify bot ls",
    "classify worker ls 2>/dev/null",
    "maru worker ls; maru routine ls",
    "maru worker ls && maru routine ls || maru bot ls",
    "maru worker start --help 2>&1 | head -40",
    "maru worker start --help 2>&1|head -n 40",
    "maru worker ls 2>/dev/null",
    "maru worker ls > /dev/null 2>&1",
    "maru worker ls &>/dev/null",
    "maru worker ls | grep -i codex | wc -l",
    "maru worker ls | grep -e 'needs input' -A 2",
    "maru worker ls | tail -n +2 | sort -r | uniq -c",
    "maru bot message helper 'a | b > c; d'",
    'maru send "2>&1 is text here"',
    "maru worker ls |& cat",
    "maru worker ls | grep 'a*b'",
    "maru send *.md",
    "ls ~/.maru/bots/ 2>&1; maru model ls 2>&1 | head; maru agent ls 2>&1 | head",
    "ls -la",
    "pwd && ls -1 memory",
    "cat instructions.md | head -20",
    "head -n 5 memory/facts.md",
    "grep -n -i 'worker' instructions.md memory/facts.md",
    "find . -maxdepth 2 -name '*.md' -type f",
    "find ~/.maru/bots -maxdepth 1",
    "cd memory && ls && cat facts.md",
    "wc -l instructions.md; du -sh .; date; whoami",
    "which codex claude",
    "echo done",
    "stat -f %z instructions.md",
    "cat ../../secrets.enc.note",
  ])("lets %s run", (command) => {
    expect(runsFree(command, CONTEXT)).toBe(true);
  });

  it.each([
    "",
    "touch ran",
    "constructor",
    "toString notes.md",
    "./maru send hi",
    "/tmp/classify send hi",
    "/bin/ls",
    "maru send $(touch ran)",
    "maru send `touch ran`",
    "maru send hi; touch ran",
    "maru send hi && touch ran",
    "maru send hi & touch ran",
    "maru worker ls > out.txt",
    "maru worker ls >> out.txt",
    "maru worker ls 2> errors.txt",
    "maru worker ls >&out.txt",
    "maru worker ls &> out.txt",
    "maru worker ls a2>&1b",
    "maru send < notes.txt",
    "maru send <<< hi",
    "maru worker ls | tee out.txt",
    "maru worker ls | sh",
    "maru worker ls |",
    "maru worker ls | ; maru bot ls",
    "maru worker ls; | head",
    "| head",
    "maru send 'unterminated",
    "echo hi > note.txt",
    "ls *.md",
    "cat memory/{a,b}.md",
    "cat ~other/notes",
    "grep -r token .",
    "grep -f patterns notes.md",
    "sort -o out.txt notes.md",
    "uniq in.txt out.txt",
    "tail -f log.txt",
    "find . -name '*.md' -delete",
    "find . -exec rm {} ;",
    "file -C -m magic",
    "date -s tomorrow",
    "env",
    "sed -n 1p notes.md",
    "cat /data/secrets.enc",
    "cat ../../secrets.enc",
    "cd ../.. && cat secrets.enc",
    "cd /data; cd /missing || cat secrets.enc",
    "cd /data | cat secrets.enc",
    "cd -",
    "cat /dev/zero",
    "cat /proc/self/environ",
  ])("does not let %s run", (command) => {
    expect(runsFree(command, CONTEXT)).toBe(false);
  });

  it("checks a path under the home folder with and without the tilde", () => {
    const home: FreeCommandContext = { cwd: "/work", home: "/data", secrets: "/data/secrets.enc" };
    expect(runsFree("cat ~/secrets.enc", home)).toBe(false);
    expect(runsFree("cd; cat secrets.enc", home)).toBe(false);
    expect(runsFree("cat ~/notes.md", home)).toBe(true);
  });
});
