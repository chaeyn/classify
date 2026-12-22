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

function initLanguage() {
  for (const link of document.querySelectorAll("body a[hreflang]")) {
    const keep = () => {
      try {
        localStorage.setItem("language", link.hreflang);
      } catch {}
    };
    link.addEventListener("click", keep);
    link.addEventListener("auxclick", keep);
  }
}

function initDemo() {
  const night = window.matchMedia("(prefers-color-scheme: dark)");
  for (const demo of document.querySelectorAll("[data-demo]")) {
    const video = demo.querySelector("video");
    const button = demo.querySelector("[data-demo-button]");
    const clip = { src: video.getAttribute("src"), poster: video.getAttribute("poster") };
    const dress = () => {
      if (!video.paused || video.currentTime > 0) return;
      for (const [name, file] of Object.entries(clip)) video.setAttribute(name, night.matches ? file.replace("demo", "demo-dark") : file);
    };
    dress();
    night.addEventListener("change", dress);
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

const portion = (value) => Math.min(1, Math.max(0, value));

function initScene() {
  const scene = document.querySelector("[data-scene]");
  const stage = scene.querySelector(".stage");
  const steps = Array.from(scene.querySelectorAll(".flow-step"));
  // Where each step starts and ends when they sit side by side, as a part of the whole way.
  const spans = [
    [0, 0.22],
    [0.22, 0.44],
    [0.42, 0.78],
    [0.76, 0.94],
  ];
  const wide = window.matchMedia("(min-width: 60rem)");
  const calm = window.matchMedia("(prefers-reduced-motion: reduce)");
  let frame = 0;

  const follow = () => {
    frame = 0;
    if (calm.matches) return;
    const view = window.innerHeight;
    if (wide.matches) {
      const { top } = scene.getBoundingClientRect();
      const tall = stage.offsetHeight;
      const lead = view * 0.4;
      const way = scene.hasAttribute("data-pinned") ? ((view - tall) / 2 - top + lead) / (scene.offsetHeight - tall + lead) : (view * 0.8 - top) / tall;
      for (const [index, [start, end]] of spans.entries()) steps[index].style.setProperty("--p", portion((way - start) / (end - start)).toFixed(3));
      return;
    }
    const boxes = steps.map((step) => step.getBoundingClientRect());
    for (const [index, { top, height }] of boxes.entries())
      steps[index].style.setProperty("--p", portion((view * 0.9 - top) / (view * 0.3 + height * 0.6)).toFixed(3));
  };
  const queue = () => {
    if (!frame) frame = window.requestAnimationFrame(follow);
  };
  const arrange = () => {
    scene.toggleAttribute("data-live", !calm.matches);
    scene.style.setProperty("--stage-height", `${stage.offsetHeight}px`);
    scene.toggleAttribute("data-pinned", !calm.matches && wide.matches && stage.offsetHeight <= window.innerHeight);
    queue();
  };
  calm.addEventListener("change", arrange);
  window.addEventListener("scroll", queue, { passive: true });
  window.addEventListener("resize", arrange);
  new ResizeObserver(arrange).observe(stage);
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
    const observer = new IntersectionObserver(enter, {
      rootMargin: `100000px 0px -${inset}% 0px`,
    });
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

// Titles move word by word. They are never hidden, only lower until they come in.
function initTitles() {
  if (!("IntersectionObserver" in window) || stillness.matches) return;
  for (const title of document.querySelectorAll("main section h2:not(.statement)")) {
    let place = 0;
    const walker = document.createTreeWalker(title, NodeFilter.SHOW_TEXT);
    const texts = [];
    while (walker.nextNode()) texts.push(walker.currentNode);
    for (const text of texts) {
      const parts = text.data.split(/([ \n]+)/).map((part) => {
        if (part.trim() === "") return part;
        const word = document.createElement("span");
        word.className = "word";
        word.textContent = part;
        word.style.setProperty("--word", String(place));
        place += 1;
        return word;
      });
      text.replaceWith(...parts);
    }
    title.dataset.enter = "";
  }
}

function initPointer() {
  if (!window.matchMedia("(hover: hover) and (pointer: fine)").matches) return;

  // Calls move once per frame with the last pointer position, and leave when the pointer goes.
  const track = (area, move, leave) => {
    let frame = 0;
    let last = null;
    area.addEventListener(
      "pointermove",
      (event) => {
        if (stillness.matches) return;
        last = { x: event.clientX, y: event.clientY };
        frame ||= window.requestAnimationFrame(() => {
          frame = 0;
          move(last);
        });
      },
      { passive: true },
    );
    area.addEventListener("pointerleave", () => {
      window.cancelAnimationFrame(frame);
      frame = 0;
      leave();
    });
  };
  const clear = (target, names) => {
    for (const name of names) target.style.removeProperty(name);
  };

  for (const card of document.querySelectorAll(".card")) {
    track(
      card,
      ({ x, y }) => {
        const box = card.getBoundingClientRect();
        const across = portion((x - box.left) / box.width);
        const down = portion((y - box.top) / box.height);
        card.style.setProperty("--tilt-x", `${((0.5 - down) * 5).toFixed(2)}deg`);
        card.style.setProperty("--tilt-y", `${((across - 0.5) * 7).toFixed(2)}deg`);
        card.style.setProperty("--light-x", `${(across * 100).toFixed(1)}%`);
        card.style.setProperty("--light-y", `${(down * 100).toFixed(1)}%`);
      },
      () => clear(card, ["--tilt-x", "--tilt-y"]),
    );
  }

  for (const shelf of document.querySelectorAll(".tiles")) {
    const tiles = Array.from(shelf.children);
    track(
      shelf,
      ({ x, y }) => {
        const { left, top } = shelf.getBoundingClientRect();
        // Offsets, not boxes: a box grows with the tile and would feed back.
        for (const tile of tiles) {
          const far = Math.hypot(
            x - left - (tile.offsetLeft - shelf.offsetLeft + tile.offsetWidth / 2),
            y - top - (tile.offsetTop - shelf.offsetTop + tile.offsetHeight / 2),
          );
          tile.style.setProperty("--near", portion(1 - far / 280).toFixed(3));
        }
      },
      () => {
        for (const tile of tiles) clear(tile, ["--near"]);
      },
    );
  }

  for (const button of document.querySelectorAll(".button-primary")) {
    track(
      button,
      ({ x, y }) => {
        const box = button.getBoundingClientRect();
        button.style.setProperty("--pull-x", `${((portion((x - box.left) / box.width) - 0.5) * 12).toFixed(1)}px`);
        button.style.setProperty("--pull-y", `${((portion((y - box.top) / box.height) - 0.5) * 8).toFixed(1)}px`);
      },
      () => clear(button, ["--pull-x", "--pull-y"]),
    );
  }
}

function initJelly() {
  for (const bot of document.querySelectorAll(".hero-bots .bot, .fan .bot")) {
    bot.addEventListener("pointerdown", () => {
      if (stillness.matches) return;
      bot.animate({ scale: ["1 1", "1.22 0.74", "0.86 1.18", "1.08 0.93", "0.98 1.03", "1 1"] }, { duration: 620, easing: "ease-out" });
    });
  }
}

initTabs();
initLanguage();
initDemo();
initScene();
initFix();
initMenu();
void initStars();
initCopyButtons();
initTitles();
initEntrances();
initGaze();
initPointer();
initJelly();
