import assert from "node:assert/strict";
import { test } from "node:test";
import { parseArgs, tmuxShim, tmuxSupported } from "./terminal-e2e.mjs";

test("parseArgs reads the options", () => {
  assert.deepEqual(parseArgs([]), {
    skipBuild: false,
    app: null,
    listDelay: 6,
    mode: "all",
  });
  assert.equal(parseArgs(["--mode", "state"]).mode, "state");
  assert.equal(parseArgs(["--mode", "raw"]).mode, "raw");
  assert.throws(() => parseArgs(["--mode", "nope"]), /needs raw, state, or all/);
  const options = parseArgs([
    "--skip-build",
    "--list-delay",
    "2",
    "--app",
    "Maru",
  ]);
  assert.equal(options.skipBuild, true);
  assert.equal(options.listDelay, 2);
  assert.match(options.app, /Maru$/);
  assert.throws(() => parseArgs(["--app"]), /needs a path/);
  assert.throws(() => parseArgs(["--list-delay", "x"]), /needs seconds/);
  assert.throws(() => parseArgs(["--nope"]), /unknown option/);
});

test("tmuxSupported wants 3.2 or newer", () => {
  assert.equal(tmuxSupported("tmux 3.0a"), false);
  assert.equal(tmuxSupported("tmux 3.2"), true);
  assert.equal(tmuxSupported("tmux 3.5a"), true);
  assert.equal(tmuxSupported("tmux next-3.6"), true);
  assert.equal(tmuxSupported("tmux 4.0"), true);
  assert.equal(tmuxSupported(""), false);
});

test("tmuxShim stalls only listings and quotes its paths", () => {
  const shim = tmuxShim({
    realTmux: "/opt/it's/tmux",
    flag: "/tmp/flag",
    log: "/tmp/log",
    delaySeconds: 3,
  });
  assert.match(shim, /\*" list-"\*\) listing=1/);
  assert.match(shim, /sleep 3/);
  assert.match(shim, /'\/opt\/it'\\''s\/tmux' "\$@"/);
});
