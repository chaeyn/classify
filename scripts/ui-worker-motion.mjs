import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { launch, pageReady } from "./bench-desktop.mjs";
import { DESKTOP_SIZES, setLanguage, setSize } from "./ui-audit.mjs";

if (process.platform !== "linux" || !process.env.DISPLAY)
  throw new Error("Use a virtual Linux display");
const parent = process.env.CLASSIFY_MOTION_DIR || ".ui-audit/motion";
mkdirSync(parent, { recursive: true });
const out = mkdtempSync(join(parent, "run-"));
const checks = [];
const app = await launch({ messages: 300 });
const { cdp } = app;
function record() {
  const trigger = document.querySelector(".worker-dock-toggle");
  const content = document.querySelector(".worker-dock-content");
  const box = trigger.getBoundingClientRect();
  const arrow = trigger.querySelector(".icon:last-child");
  return {
    expanded: trigger.getAttribute("aria-expanded") === "true",
    height: content.getBoundingClientRect().height,
    angle: getComputedStyle(arrow).rotate,
    x: box.x + box.width / 2,
    y: box.y + box.height / 2,
  };
}
async function toggle(mode, profile) {
  const before = await cdp.evaluate(record);
  await cdp.evaluate(() => {
    const area = document.querySelector(".worker-dock");
    window.motionProbe = [];
    const watch = (e) => {
      if (
        !e.target.matches(
          ".worker-dock-content, .worker-dock-toggle > .icon:last-child",
        )
      )
        return;
      window.motionProbe.push(e.animationName ?? e.propertyName);
      for (const animation of e.target.getAnimations()) {
        animation.pause();
        animation.currentTime = animation.effect.getTiming().duration / 2;
      }
    };
    area.addEventListener("animationstart", watch);
    area.addEventListener("transitionstart", watch);
    window.releaseProbe = () => {
      area.removeEventListener("animationstart", watch);
      area.removeEventListener("transitionstart", watch);
      for (const animation of area.getAnimations({ subtree: true }))
        if (animation.playState === "paused") animation.play();
      return window.motionProbe;
    };
  });
  if (mode === "keyboard") {
    await cdp.evaluate(() =>
      document.querySelector(".worker-dock-toggle").focus(),
    );
    for (const type of ["keyDown", "keyUp"])
      await cdp.send("Input.dispatchKeyEvent", {
        type,
        key: " ",
        code: "Space",
        windowsVirtualKeyCode: 32,
      });
  } else {
    for (const type of ["mousePressed", "mouseReleased"])
      await cdp.send("Input.dispatchMouseEvent", {
        type,
        button: "left",
        x: before.x,
        y: before.y,
        clickCount: 1,
      });
  }
  await delay(180);
  const middle = await cdp.evaluate(record);
  const shot =
    [profile.id, mode, before.expanded ? "close" : "open"].join("-") + ".png";
  const { data } = await cdp.send("Page.captureScreenshot", {
    format: "png",
    clip: {
      x: Math.floor(before.x) - 380,
      y: profile.height - 260,
      width: 760,
      height: 260,
      scale: 1,
    },
  });
  writeFileSync(join(out, shot), Buffer.from(data, "base64"));
  const events = await cdp.evaluate(() => window.releaseProbe());
  await delay(400);
  const after = await cdp.evaluate(record);
  const done =
    before.expanded !== after.expanded &&
    (after.expanded ? after.height > 0 : after.height === 0);
  const passed =
    done &&
    (mode === "pointer"
      ? events.includes(
          before.expanded ? "motion-work-collapse" : "motion-work-expand",
        ) &&
        events.includes("rotate") &&
        middle.height > 0 &&
        middle.height < Math.max(before.height, after.height)
      : events.length === 0);
  checks.push({ shot, mode, before, middle, after, events, passed });
  if (!passed) console.error(shot, { before, middle, after, events });
  writeFileSync(join(out, "report.json"), JSON.stringify(checks, null, 2));
}
try {
  await cdp.send("Page.enable");
  await cdp.evaluate(pageReady);
  await cdp.evaluate(setLanguage, "ko");
  for (const profile of DESKTOP_SIZES) {
    await setSize(cdp, profile);
    await delay(400);
    for (const mode of ["pointer", "keyboard", "reduced"]) {
      await cdp.send("Emulation.setEmulatedMedia", {
        features: [
          {
            name: "prefers-reduced-motion",
            value: mode === "reduced" ? "reduce" : "no-preference",
          },
        ],
      });
      await delay(270);
      await toggle(mode, profile);
      await delay(270);
      await toggle(mode, profile);
    }
  }
} finally {
  cdp.close();
  await app.close();
}
console.log(
  checks.length,
  "worker toggles,",
  checks.filter((c) => !c.passed).length,
  "failed",
);
if (checks.some((c) => !c.passed)) process.exitCode = 1;
