import assert from "node:assert/strict";
import { test } from "node:test";
import { fillGoogleClient, googleClientSource } from "./google-client.mjs";

const CLIENT = { MARU_GOOGLE_CLIENT_ID: "test.apps.googleusercontent.com", MARU_GOOGLE_CLIENT_SECRET: "test-secret" };

test("fills nothing while the Google MCP switch is off, even with both values set", () => {
  const off = { CLASSIFY_GOOGLE_MCP: "0" };
  const written = [];
  assert.equal(fillGoogleClient({ ...off, ...CLIENT }, (path, text) => written.push({ path, text })), false);
  assert.equal(fillGoogleClient(off, (path, text) => written.push({ path, text })), false);
  assert.equal(written.length, 0);
});

test("fills the default Google client by default in this release", () => {
  const written = [];
  assert.equal(fillGoogleClient(CLIENT, (path, text) => written.push({ path, text })), true);
  assert.equal(written.length, 1);
});

test("fills the default Google client only when both values are set", () => {
  const on = { CLASSIFY_GOOGLE_MCP: "1" };
  const written = [];
  const write = (path, text) => written.push({ path, text });
  assert.equal(fillGoogleClient(on, write), false);
  assert.equal(fillGoogleClient({ ...on, MARU_GOOGLE_CLIENT_ID: "test.apps.googleusercontent.com" }, write), false);
  assert.equal(written.length, 0);
  assert.throws(() => fillGoogleClient({ ...on, MARU_GOOGLE_CLIENT_ID: "bad\"", MARU_GOOGLE_CLIENT_SECRET: "s" }, write), /not a Google client id/);
  assert.equal(fillGoogleClient({ ...on, ...CLIENT }, write), true);
  assert.match(written[0].path, /packages\/sign-in\/src\/google-client\.ts$/);
  assert.equal(written[0].text, googleClientSource("test.apps.googleusercontent.com", "test-secret"));
  assert.match(written[0].text, /clientSecret: "test-secret"/);
});
