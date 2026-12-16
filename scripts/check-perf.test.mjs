import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { regressions, rowsToMeasured, tokenBaselines, tokensMeasured, tokensToMeasured } from "./check-perf.mjs";

const baseline = { startupJsKb: { value: 1000, marginPct: 5 } };

test("a number inside the margin passes", () => {
  assert.deepEqual(regressions(baseline, { startupJsKb: 1050 }), []);
  assert.deepEqual(regressions(baseline, { startupJsKb: 900 }), []);
});

test("a number past the margin fails with the limit", () => {
  assert.deepEqual(regressions(baseline, { startupJsKb: 1050.1 }), [
    { name: "startupJsKb", value: 1000, limit: 1050, now: 1050.1 },
  ]);
});

test("a baseline with no measurement fails", () => {
  assert.equal(regressions(baseline, {})[0].now, null);
});

test("rows become a measurement map keyed by id", () => {
  assert.deepEqual(
    rowsToMeasured([
      { id: "idleRssMb", label: "daemon idle RSS", value: 160.4, unit: "MB" },
      { id: "turnStartMs", label: "turn start to model request", value: 25.9, unit: "ms" },
    ]),
    { idleRssMb: 160.4, turnStartMs: 25.9 },
  );
});

test("the committed baselines are well formed", () => {
  const file = new URL("../perf/baselines.json", import.meta.url);
  const { bundle, server, tokens } = JSON.parse(readFileSync(file, "utf8"));
  for (const name of ["startupJsKb", "startupCssKb", "totalJsKb"]) {
    assert.ok(bundle[name].value > 0, `${name} value`);
    assert.ok(bundle[name].marginPct > 0, `${name} margin`);
  }
  for (const name of ["idleRssMb", "busyRssMb", "turnStartMs"]) {
    assert.ok(server[name].value > 0, `${name} value`);
    assert.ok(server[name].marginPct > 0, `${name} margin`);
  }
  assert.equal(tokens.marginPct, 1);
  for (const wire of ["agent", "chat"]) {
    for (const scenario of ["chat", "tools", "long", "memory"]) {
      const row = tokens.wires[wire]?.[scenario];
      assert.ok(row !== undefined, `${wire}.${scenario}`);
      assert.ok(row.inputTotal > 0, `${wire}.${scenario}.inputTotal`);
      assert.ok(row.billedTotal > 0, `${wire}.${scenario}.billedTotal`);
    }
  }
  for (const wire of ["agent", "chat", "responses", "subscription", "antigravity"]) {
    for (const scenario of ["team", "return"]) {
      const row = tokens.wires[wire]?.[scenario];
      assert.ok(row !== undefined, `${wire}.${scenario}`);
      assert.ok(row.costTotal > 0, `${wire}.${scenario}.costTotal`);
    }
  }
});

test("token baselines flatten to wire, scenario, and measure", () => {
  const tokens = {
    marginPct: 1,
    wires: {
      agent: { chat: { inputTotal: 20531, billedTotal: 5091 }, team: { costTotal: 7554 } },
      chat: { chat: { inputTotal: 18035, billedTotal: 3900 } },
    },
  };
  assert.deepEqual(tokenBaselines(tokens), {
    "agent.chat.inputTotal": { value: 20531, marginPct: 1 },
    "agent.chat.billedTotal": { value: 5091, marginPct: 1 },
    "agent.team.costTotal": { value: 7554, marginPct: 1 },
    "chat.chat.inputTotal": { value: 18035, marginPct: 1 },
    "chat.chat.billedTotal": { value: 3900, marginPct: 1 },
  });
});

test("a token bench report becomes the measured map", () => {
  const report = {
    wires: [
      { id: "agent", scenarios: [{ id: "chat", result: { inputTotal: 20531, billedTotal: 5091 } }] },
      { id: "chat", scenarios: [{ id: "long", result: { inputTotal: 141458, billedTotal: 20689 } }] },
      { id: "agent", scenarios: [{ id: "team", result: { inputTotal: 19152, billedTotal: 5840, costTotal: 7554 } }] },
    ],
  };
  assert.deepEqual(tokensToMeasured(report), {
    "agent.chat.inputTotal": 20531,
    "agent.chat.billedTotal": 5091,
    "chat.long.inputTotal": 141458,
    "chat.long.billedTotal": 20689,
    "agent.team.inputTotal": 19152,
    "agent.team.billedTotal": 5840,
    "agent.team.costTotal": 7554,
  });
});

test("a cost above the margin fails with the limit", () => {
  const cost = tokenBaselines({ marginPct: 1, wires: { agent: { team: { costTotal: 7554 } } } });
  assert.equal(regressions(cost, { "agent.team.costTotal": 7640 })[0].limit, 7629.54);
  assert.deepEqual(regressions(cost, { "agent.team.costTotal": 7554 }), []);
});

test("a failed token bench reports every row as not measured", () => {
  assert.deepEqual(tokensMeasured("/nonexistent/maru"), {});
});
