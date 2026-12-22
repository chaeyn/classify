document.documentElement.classList.add("has-js");

function initTabs() {
  for (const group of document.querySelectorAll("[data-tabs]")) {
    const tabs = Array.from(group.querySelectorAll('[role="tab"]'));

    const activate = (chosen) => {
      for (const tab of tabs) {
        const selected = tab === chosen;
        tab.setAttribute("aria-selected", String(selected));
        tab.tabIndex = selected ? 0 : -1;
        document.getElementById(tab.getAttribute("aria-controls")).hidden = !selected;
      }
    };

    for (const [index, tab] of tabs.entries()) {
      tab.addEventListener("click", () => activate(tab));
      tab.addEventListener("keydown", (event) => {
        const next = {
          ArrowDown: (index + 1) % tabs.length,
          ArrowUp: (index - 1 + tabs.length) % tabs.length,
          Home: 0,
          End: tabs.length - 1,
        }[event.key];
        if (next === undefined) return;
        event.preventDefault();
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
      label.textContent = playing ? "Stop" : idle;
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
      label.textContent = ok ? "Copied" : "Select it";
      live.textContent = ok
        ? "Command copied to clipboard."
        : "Could not copy. Select the command and copy it.";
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

initTabs();
initDemo();
initMenu();
initCopyButtons();
