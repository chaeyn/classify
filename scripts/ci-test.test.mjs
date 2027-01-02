import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { childStatus, run, vitestFiles } from "./ci-test.mjs";

const KILL = ["-e", "process.kill(process.pid, 'SIGKILL')"];

test("a child killed by a signal is a failure", () => {
  const result = spawnSync(process.execPath, KILL, { encoding: "utf8" });
  assert.equal(result.status, null);
  assert.equal(result.signal, "SIGKILL");
  assert.equal(childStatus(result), 1);
});

test("run fails when its child is killed by a signal", () => {
  let exited = null;
  const code = run(process.execPath, KILL, {
    exit: (value) => {
      exited = value;
    },
  });
  assert.equal(exited, 1);
  assert.equal(code, 1);
});

test("run keeps a nonzero child status", () => {
  let exited = null;
  const code = run(process.execPath, ["-e", "process.exit(7)"], {
    exit: (value) => {
      exited = value;
    },
  });
  assert.equal(exited, 7);
  assert.equal(code, 7);
});

test("vitestFiles fails when the list child is killed by a signal", () => {
  let exited = null;
  const files = vitestFiles([], {
    spawn: () => ({ status: null, signal: "SIGKILL", stdout: "" }),
    exit: (value) => {
      exited = value;
    },
  });
  assert.equal(exited, 1);
  assert.deepEqual(files, []);
});
