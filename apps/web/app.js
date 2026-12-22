document.documentElement.classList.add("has-js");

const TEXT = {
  en: {
    stop: "Stop",
    copied: "Copied",
    copyFailed: "Select it",
    copiedStatus: "Command copied to clipboard.",
    copyFailedStatus: "Could not copy. Select the command and copy it.",
  },
  ko: {
    stop: "멈추기",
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
    const image = demo.querySelector("img");
    const button = demo.querySelector("[data-demo-button]");
    const label = demo.querySelector("[data-demo-label]");
    const poster = image.getAttribute("src");
    const idle = label.textContent;
    let timer = 0;

    const show = (playing) => {
      window.clearTimeout(timer);
      demo.toggleAttribute("data-playing", playing);
      image.src = playing ? image.dataset.clip : poster;
      label.textContent = playing ? TEXT.stop : idle;
    };

    image.addEventListener("load", () => {
      if (!demo.hasAttribute("data-playing")) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => show(false), Number(image.dataset.seconds) * 1000);
    });
    button.hidden = false;
    button.addEventListener("click", () => show(!demo.hasAttribute("data-playing")));
  }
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
  observe("[data-enter]:not(.plan, .flow-step)", 8);
  observe(".plan[data-enter]", 30);
  const flow = observe(".flow-step", 35);

  const stage = document.querySelector("[data-routing]");
  const replay = stage.querySelector("[data-replay]");
  replay.hidden = false;
  replay.addEventListener("click", () => {
    const steps = stage.querySelectorAll(".flow-step");
    for (const step of steps) step.dataset.enter = "wait";
    if (stage.getBoundingClientRect().top < 0) stage.scrollIntoView({ block: "start", behavior: "instant" });
    window.requestAnimationFrame(() => {
      for (const step of steps) flow.observe(step);
    });
  });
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
initFix();
initMenu();
initCopyButtons();
initEntrances();
initGaze();
