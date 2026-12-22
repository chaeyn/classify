document.documentElement.classList.add("has-js");

const TEXT = {
  en: {
    copied: "Copied",
    copyFailed: "Select it",
    copiedStatus: "Command copied to clipboard.",
    copyFailedStatus: "Could not copy. Select the command and copy it.",
  },
  ko: {
    copied: "복사됨",
    copyFailed: "직접 선택",
    copiedStatus: "명령을 클립보드에 복사했어요.",
    copyFailedStatus: "복사하지 못했어요. 명령을 직접 선택해 복사하세요.",
  },
}[document.documentElement.lang];

const stillness = window.matchMedia("(prefers-reduced-motion: reduce)");

function initTabs() {
  for (const group of document.querySelectorAll("[data-tabs]")) {
    const tabs = Array.from(group.querySelectorAll('[role="tab"]'));
    const upright = group.querySelector('[role="tablist"]').getAttribute("aria-orientation") === "vertical";

    const activate = (chosen) => {
      for (const tab of tabs) {
        const selected = tab === chosen;
        tab.setAttribute("aria-selected", String(selected));
        tab.tabIndex = selected ? 0 : -1;
        document.getElementById(tab.getAttribute("aria-controls")).hidden = !selected;
      }
    };

    for (const [index, tab] of tabs.entries()) {
      tab.addEventListener("click", () => {
        group.dataset.switched = "true";
        activate(tab);
      });
      tab.addEventListener("keydown", (event) => {
        const after = (index + 1) % tabs.length;
        const before = (index - 1 + tabs.length) % tabs.length;
        const next = {
          ...(upright ? { ArrowDown: after, ArrowUp: before } : { ArrowRight: after, ArrowLeft: before }),
          Home: 0,
          End: tabs.length - 1,
        }[event.key];
        if (next === undefined) return;
        event.preventDefault();
        group.dataset.switched = "true";
        activate(tabs[next]);
        tabs[next].focus();
      });
    }

    activate(tabs[0]);
  }
}

function initDemo() {
  for (const demo of document.querySelectorAll("[data-demo]")) {
    const video = demo.querySelector("video");
    const button = demo.querySelector("[data-demo-button]");
    const rest = () => {
      video.controls = false;
      button.hidden = false;
    };
    rest();
    button.addEventListener("click", () => {
      button.hidden = true;
      video.controls = true;
      video.focus();
      video.play().catch(() => {});
    });
    video.addEventListener("ended", () => {
      const inside = demo.contains(document.activeElement);
      rest();
      if (inside) button.focus({ preventScroll: true });
    });
  }
}

function initScene() {
  const scene = document.querySelector("[data-scene]");
  const stage = scene.querySelector(".stage");
  const beats = Array.from(scene.querySelectorAll(".beats li"));
  const turns = Array.from(scene.querySelectorAll(".turn"));
  const seats = Array.from(scene.querySelectorAll(".seat"));
  const words = scene.querySelector(".seats").dataset;
  const roomy = window.matchMedia("(prefers-reduced-motion: no-preference) and (min-height: 35rem)");
  const last = turns.length * beats.length - 1;
  let shown = -1;
  let frame = 0;

  const show = (beat) => {
    if (beat === shown) return;
    shown = beat;
    const round = Math.floor(beat / beats.length);
    const phase = beat % beats.length;
    scene.dataset.phase = String(phase);
    for (const [index, item] of beats.entries()) item.toggleAttribute("data-on", index === phase);
    for (const [index, turn] of turns.entries()) {
      const answered = index < round || (index === round && phase === 3);
      turn.dataset.state = index > round ? "ahead" : answered ? "answered" : "asked";
      turn.toggleAttribute("data-now", index === round);
    }
    const { answer, read } = turns[round].dataset;
    for (const seat of seats) {
      const bot = seat.dataset.seat;
      const role = bot === answer ? "answer" : bot === read ? "read" : "skip";
      seat.dataset.role = phase < 2 ? "waiting" : role;
      seat.querySelector(".role").textContent = words[role];
    }
  };

  const follow = () => {
    frame = 0;
    if (!roomy.matches) return;
    const room = scene.offsetHeight - stage.offsetHeight;
    const gone = parseFloat(getComputedStyle(stage).top) - scene.getBoundingClientRect().top;
    const progress = Math.min(1, Math.max(0, gone / room));
    scene.style.setProperty("--progress", progress.toFixed(4));
    show(Math.min(last, Math.floor(progress * (last + 1))));
  };
  const queue = () => {
    if (!frame) frame = window.requestAnimationFrame(follow);
  };
  const arrange = () => {
    scene.toggleAttribute("data-live", roomy.matches);
    if (!roomy.matches) show(last);
    queue();
  };
  roomy.addEventListener("change", arrange);
  window.addEventListener("scroll", queue, { passive: true });
  window.addEventListener("resize", queue);
  arrange();
}

function initFix() {
  for (const fix of document.querySelectorAll("[data-fix]")) {
    const button = fix.querySelector("[data-fix-button]");
    const correct = button.textContent;
    const show = (fixed) => {
      fix.dataset.fix = fixed ? "on" : "off";
      button.textContent = fixed ? button.dataset.undo : correct;
    };
    show(false);
    button.hidden = false;
    button.addEventListener("click", () => show(fix.dataset.fix === "off"));
  }
}

async function initStars() {
  const places = document.querySelectorAll("[data-stars]");
  try {
    const answer = await fetch("https://api.github.com/repos/chaeyn/classify");
    if (!answer.ok) return;
    const { stargazers_count: stars } = await answer.json();
    if (!Number.isInteger(stars)) return;
    for (const place of places) {
      place.textContent = stars.toLocaleString(document.documentElement.lang);
      place.hidden = false;
    }
  } catch {
    // The link works without a number.
  }
}

function initMenu() {
  const menu = document.querySelector(".menu");
  if (!menu) return;
  const close = () => {
    menu.open = false;
  };
  menu.addEventListener("click", (event) => {
    if (event.target.closest("a")) close();
  });
  document.addEventListener("click", (event) => {
    if (!menu.contains(event.target)) close();
  });
  menu.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || !menu.open) return;
    close();
    menu.querySelector("summary").focus();
  });
}

function fallbackCopy(text) {
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.opacity = "0";
  document.body.appendChild(area);
  area.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  }
  document.body.removeChild(area);
  return ok;
}

async function copyText(text) {
  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return fallbackCopy(text);
    }
  }
  return fallbackCopy(text);
}

function initCopyButtons() {
  const live = document.getElementById("copy-status");
  for (const button of document.querySelectorAll("[data-copy-text]")) {
    const label = button.querySelector("[data-copy-label]");
    const idle = label.textContent;
    let timer = 0;

    button.addEventListener("click", async () => {
      const ok = await copyText(button.dataset.copyText);
      label.textContent = ok ? TEXT.copied : TEXT.copyFailed;
      live.textContent = ok ? TEXT.copiedStatus : TEXT.copyFailedStatus;
      if (ok) button.dataset.copied = "true";
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        delete button.dataset.copied;
        label.textContent = idle;
        live.textContent = "";
      }, 1800);
    });
  }
}

function initEntrances() {
  if (!("IntersectionObserver" in window) || stillness.matches) return;
  const rest = async (target) => {
    const played = await Promise.allSettled(target.getAnimations({ subtree: true }).map(({ finished }) => finished));
    if (played.every(({ status }) => status === "fulfilled")) target.dataset.enter = "done";
  };
  const enter = (entries, observer) => {
    const orders = new Map();
    for (const { target, isIntersecting, boundingClientRect } of entries) {
      if (!isIntersecting) {
        if (boundingClientRect.top >= window.innerHeight) target.dataset.enter = "wait";
        continue;
      }
      observer.unobserve(target);
      if (target.dataset.enter !== "wait") continue;
      const group = target.closest("ul, ol, .cards");
      const order = orders.get(group) ?? 0;
      orders.set(group, order + 1);
      target.style.setProperty("--order", String(order));
      target.dataset.enter = "in";
      void rest(target);
    }
  };
  const observe = (selector, inset) => {
    const observer = new IntersectionObserver(enter, { rootMargin: `100000px 0px -${inset}% 0px` });
    for (const target of document.querySelectorAll(selector)) observer.observe(target);
    return observer;
  };
  observe("[data-enter]:not(.plan)", 8);
  observe(".plan[data-enter]", 30);
}

function initGaze() {
  if (!window.matchMedia("(hover: hover) and (pointer: fine)").matches) return;
  const bots = Array.from(document.querySelectorAll(".hero-bots .bot, .fan .bot"));
  let pointer = null;
  let frame = 0;

  const look = () => {
    frame = 0;
    const boxes = bots.map((bot) => bot.getBoundingClientRect());
    for (const [index, bot] of bots.entries()) {
      const box = boxes[index];
      const x = pointer ? pointer.x - (box.left + box.width / 2) : 0;
      const y = pointer ? pointer.y - (box.top + box.height / 2) : 0;
      const reach = Math.max(Math.hypot(x, y), box.width);
      bot.style.setProperty("--gaze-x", `${((x / reach) * 5).toFixed(2)}px`);
      bot.style.setProperty("--gaze-y", `${((y / reach) * 4).toFixed(2)}px`);
    }
  };
  const follow = (next) => {
    if (stillness.matches) return;
    pointer = next;
    if (frame === 0) frame = window.requestAnimationFrame(look);
  };

  document.addEventListener("pointermove", (event) => follow({ x: event.clientX, y: event.clientY }), {
    passive: true,
  });
  document.documentElement.addEventListener("pointerleave", () => follow(null));
}

initTabs();
initDemo();
initScene();
initFix();
initMenu();
void initStars();
initCopyButtons();
initEntrances();
initGaze();
