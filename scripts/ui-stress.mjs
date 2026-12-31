import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { launch } from "./bench-desktop.mjs";
import {
  DESKTOP_SIZES,
  PAGE_INIT,
  enterState,
  reload,
  setLanguage,
  setSize,
} from "./ui-audit.mjs";

if (process.platform !== "linux" || !process.env.DISPLAY)
  throw new Error(
    "Run the desktop build under Linux Xvfb with xvfb-run -a npm run ui:stress",
  );
const seed = Number(process.env.CLASSIFY_STRESS_SEED ?? 132);
if (!Number.isSafeInteger(seed)) throw new Error("Expected an integer seed");
let state = seed >>> 0;
function random(limit) {
  state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
  return Math.floor((state / 4294967296) * limit);
}
const parent = process.env.CLASSIFY_STRESS_DIR || ".ui-audit/stress";
mkdirSync(parent, { recursive: true });
const out = mkdtempSync(join(parent, "run-"));
const report = { seed, complete: false, samples: [], errors: [] };
function save() {
  writeFileSync(
    join(out, "report.json"),
    JSON.stringify(report, null, 2) + "\n",
  );
}
function measure(queue, paused, draft, count, theme, lang) {
  const errors = [...window.__uiAudit.errors];
  const get = (selector) => document.querySelector(selector);
  function check(condition, reason) {
    if (!condition) errors.push(reason);
  }
  function target(selector) {
    const node = get(selector);
    if (!node) {
      errors.push("missing " + selector);
      return null;
    }
    const box = node.getBoundingClientRect();
    const x = box.x + box.width / 2,
      y = box.y + box.height / 2;
    check(
      box.width > 0 &&
        box.height > 0 &&
        box.left >= 0 &&
        box.right <= innerWidth &&
        box.top >= 0 &&
        box.bottom <= innerHeight,
      "outside viewport " + selector,
    );
    check(
      node.contains(document.elementFromPoint(x, y)),
      "blocked " + selector,
    );
    return { x, y };
  }
  const input = get("textarea.composer-input");
  check(document.documentElement.lang === lang, "wrong language");
  check(document.documentElement.dataset.theme === theme, "wrong theme");
  check(input?.value === draft, "draft changed");
  check(
    document.querySelectorAll(".composer .attachment-thumb-image").length ===
      count,
    "attachments changed",
  );
  target("textarea.composer-input");
  target(".composer .send-button");
  const activity = get(".composer-activity");
  check(
    !activity || activity.scrollWidth <= activity.clientWidth + 1,
    "activity overflows horizontally",
  );
  const thread = get(".thread-scroll");
  const gap = thread
    ? thread.scrollHeight - thread.clientHeight - thread.scrollTop
    : null;
  let jump = null;
  if (queue) {
    const field = get(".message-queue-text[data-editing]");
    check(
      document.querySelectorAll(".message-queue-item").length === 3,
      "queue count changed",
    );
    check(field && document.activeElement === field, "queue editor lost focus");
    target(".message-queue-text[data-editing]");
    if (field && activity) {
      const row = field.closest(".message-queue-item").getBoundingClientRect(),
        box = activity.getBoundingClientRect();
      check(
        row.top >= box.top - 1 && row.bottom <= box.bottom + 1,
        "edited row clipped",
      );
    }
  } else {
    check(thread?.clientHeight >= 60, "no reading space");
    if (paused) {
      check(gap > 320, "lost paused position");
      jump = target("button.scroll-to-bottom[data-visible]");
    } else check(gap !== null && gap <= 4, "did not return to bottom");
    if (draft)
      check(!get(".composer .send-button")?.disabled, "cannot send draft");
  }
  return {
    width: innerWidth,
    height: innerHeight,
    thread: thread?.clientHeight,
    gap,
    jump,
    errors,
  };
}
async function exercise(queue, theme, lang, count) {
  const app = await launch(
    queue ? { query: { fakeQueue: "1" } } : { messages: 300 },
  );
  const { cdp } = app;
  const label = [queue ? "queue" : "draft", theme, lang, count].join("-");
  let draft = "";
  try {
    await cdp.send("Page.enable");
    await cdp.send("Page.addScriptToEvaluateOnNewDocument", {
      source: PAGE_INIT,
    });
    await cdp.send("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-reduced-motion", value: "reduce" }],
    });
    await cdp.evaluate(
      (value) =>
        localStorage.setItem(
          "maru.appearance",
          JSON.stringify({ theme: value }),
        ),
      theme,
    );
    await setSize(cdp, DESKTOP_SIZES[0]);
    await reload(cdp);
    await cdp.evaluate(
      enterState,
      queue ? "queue-edit" : "scroll-up",
      queue ? 2 : null,
      false,
    );
    await cdp.evaluate(setLanguage, lang);
    async function sample(step, width, height, paused = true, images = count) {
      await setSize(cdp, { width, height });
      await cdp.evaluate(async () => {
        await document.fonts.ready;
        await new Promise((r) =>
          requestAnimationFrame(() => requestAnimationFrame(r)),
        );
      });
      await delay(350);
      const info = await cdp.evaluate(
        measure,
        queue,
        paused,
        draft,
        images,
        theme,
        lang,
      );
      const shot = label + "-" + step + ".png";
      const { data } = await cdp.send("Page.captureScreenshot", {
        format: "png",
      });
      writeFileSync(join(out, shot), Buffer.from(data, "base64"));
      report.samples.push({
        shot,
        step,
        theme,
        lang,
        images,
        lines: draft ? draft.split("\n").length : 0,
        ...info,
      });
      save();
      if (info.errors.length) console.error(shot, info.errors);
      return info;
    }
    if (queue) {
      for (const { id, width, height } of DESKTOP_SIZES)
        await sample(id, width, height);
      await sample("short", 640, 400);
      await sample("restore", 1512, 982);
      return;
    }
    await sample("paused", 1512, 982, true, 0);
    if (count) await cdp.evaluate(enterState, "composer-images", count, false);
    const sentence =
      lang === "ko"
        ? "첨부한 시안의 간격과 배치를 확인해 주세요."
        : "Check the spacing and layout of each draft.";
    draft = Array.from({ length: 8 }, (_, i) => i + 1 + ". " + sentence).join(
      "\n",
    );
    await cdp.evaluate(() =>
      document.querySelector("textarea.composer-input").focus(),
    );
    await cdp.send("Input.insertText", { text: draft });
    for (const { id, width, height } of DESKTOP_SIZES)
      await sample(id, width, height);
    await sample("short", 640, 400);
    const extra = "\n" + "example.com/long-path/".repeat(12) + "\n" + sentence;
    await cdp.send("Input.insertText", { text: extra });
    draft += extra;
    const order = [...DESKTOP_SIZES];
    for (let i = 0; i < DESKTOP_SIZES.length; i++) {
      const [next] = order.splice(random(order.length), 1);
      await sample("long-" + next.id, next.width, next.height);
    }
    const size =
      count === 4
        ? { width: 640, height: 400 }
        : DESKTOP_SIZES[random(DESKTOP_SIZES.length)];
    const last = await sample("overflow", size.width, size.height);
    if (last.errors.length || !last.jump) return;
    for (const type of ["mousePressed", "mouseReleased"])
      await cdp.send("Input.dispatchMouseEvent", {
        type,
        button: "left",
        clickCount: 1,
        ...last.jump,
      });
    await sample("jump", size.width, size.height, false);
    await sample("restore", 1512, 982, false);
  } finally {
    cdp.close();
    await app.close();
  }
}
console.log("Stress output", relative(process.cwd(), out), "seed", seed);
save();
for (const [theme, lang, count] of [
  ["light", "ko", 4],
  ["dark", "en", 1],
  ["dark", "ko", 8],
  ["light", "en", 0],
]) {
  for (const queue of [true, false]) {
    try {
      await exercise(queue, theme, lang, queue ? 0 : count);
    } catch (error) {
      report.errors.push({ theme, lang, queue, error: String(error) });
      console.error(error);
      save();
    }
  }
}
report.complete = report.errors.length === 0 && report.samples.length === 64;
const failures = report.samples.filter((s) => s.errors.length);
save();
console.log(
  report.samples.length,
  "screens,",
  failures.length,
  "failed,",
  report.errors.length,
  "scenario errors",
);
if (!report.complete || failures.length) process.exitCode = 1;
