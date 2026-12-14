import assert from "node:assert/strict";
import { test } from "node:test";
import { frameList } from "./demo-gif.mjs";

test("frame durations follow the screencast clock, however fast frames arrive", () => {
  const frames = [
    { file: "/f/0.jpg", at: 10 },
    { file: "/f/1.jpg", at: 10.01 },
    { file: "/f/2.jpg", at: 12 },
  ];
  const durations = [
    ...frameList(frames, 13).matchAll(/^duration (\S+)$/gm),
  ].map((m) => Number(m[1]));
  assert.deepEqual(durations, [0.01, 1.99, 1]);
  assert.ok(frameList(frames, 13).trimEnd().endsWith("file '/f/2.jpg'"));
});
