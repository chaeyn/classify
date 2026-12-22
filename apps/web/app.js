document.documentElement.classList.add("has-js");

function initInstallTabs() {
  const widgets = document.querySelectorAll("[data-install-widget]");
  for (const widget of widgets) {
    const tabs = Array.from(widget.querySelectorAll('[role="tab"]'));
    const panels = Array.from(widget.querySelectorAll('[role="tabpanel"]'));
    const note = widget.querySelector("[data-install-note]");

    function activate(targetId, focusTab) {
      for (const tab of tabs) {
        const selected = tab.getAttribute("aria-controls") === targetId;
        tab.setAttribute("aria-selected", selected ? "true" : "false");
        tab.tabIndex = selected ? 0 : -1;
        if (selected && focusTab) tab.focus();
        if (selected && note) {
          note.textContent = tab.dataset.note || "";
        }
      }
      for (const panel of panels) {
        panel.hidden = panel.id !== targetId;
      }
    }

    for (const tab of tabs) {
      tab.addEventListener("click", () => {
        const controls = tab.getAttribute("aria-controls");
        if (controls) activate(controls, false);
      });
      tab.addEventListener("keydown", (event) => {
        const index = tabs.indexOf(tab);
        let next = -1;
        if (event.key === "ArrowRight") next = (index + 1) % tabs.length;
        else if (event.key === "ArrowLeft")
          next = (index - 1 + tabs.length) % tabs.length;
        else if (event.key === "Home") next = 0;
        else if (event.key === "End") next = tabs.length - 1;
        if (next >= 0) {
          event.preventDefault();
          const controls = tabs[next].getAttribute("aria-controls");
          if (controls) activate(controls, true);
        }
      });
    }

    const initial =
      tabs.find((tab) => tab.getAttribute("aria-selected") === "true") ||
      tabs[0];
    if (initial) {
      const controls = initial.getAttribute("aria-controls");
      if (controls) activate(controls, false);
    }
  }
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
  const buttons = document.querySelectorAll("[data-copy-text]");
  for (const button of buttons) {
    const label = button.querySelector("[data-copy-label]") || button;
    const defaultLabel = label.textContent || "Copy";
    let timer = 0;

    button.addEventListener("click", async () => {
      const text = button.dataset.copyText || "";
      if (!text) return;
      const ok = await copyText(text);
      if (!ok) return;
      button.dataset.copied = "true";
      label.textContent = "Copied";
      if (live) live.textContent = "Command copied to clipboard.";
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        delete button.dataset.copied;
        label.textContent = defaultLabel;
      }, 1800);
    });
  }
}

async function hydrateGitHubStats() {
  if (
    window.location.protocol !== "https:" &&
    window.location.protocol !== "http:"
  )
    return;
  const starBadge = document.getElementById("github-stars");
  const contributorsList = document.getElementById("contributors-list");
  if (!starBadge && !contributorsList) return;

  try {
    const repoRes = await fetch(
      "https://api.github.com/repos/chaeyn/classify",
      {
        headers: { Accept: "application/vnd.github+json" },
      },
    );
    if (repoRes.ok && starBadge) {
      const repo = await repoRes.json();
      if (typeof repo.stargazers_count === "number") {
        starBadge.textContent = repo.stargazers_count.toLocaleString("en-US");
        starBadge.hidden = false;
      }
    }
  } catch {}

  try {
    if (!contributorsList) return;
    const contribRes = await fetch(
      "https://api.github.com/repos/chaeyn/classify/contributors?per_page=12",
      { headers: { Accept: "application/vnd.github+json" } },
    );
    if (!contribRes.ok) return;
    const contributors = await contribRes.json();
    if (!Array.isArray(contributors) || contributors.length === 0) return;
    const humans = contributors.filter((item) => item && item.type === "User");
    if (humans.length === 0) return;

    contributorsList.replaceChildren();
    for (const person of humans) {
      const link = document.createElement("a");
      link.className = "contributor-chip";
      link.href = person.html_url;
      link.rel = "noopener noreferrer";
      const avatar = document.createElement("img");
      avatar.src = person.avatar_url;
      avatar.alt = "";
      avatar.width = 22;
      avatar.height = 22;
      avatar.loading = "lazy";
      const name = document.createElement("span");
      name.textContent = `@${person.login}`;
      link.append(avatar, name);
      contributorsList.appendChild(link);
    }
  } catch {}
}

function initLineup() {
  const hero = document.querySelector("[data-hero]");
  const stage = hero?.querySelector(".lineup-stage");
  if (!hero || !stage) return;
  const buttons = Array.from(stage.querySelectorAll("[data-bot]"));
  const name = stage.querySelector("[data-bubble-name]");
  const line = stage.querySelector("[data-bubble-line]");
  for (const [index, button] of buttons.entries()) {
    button.addEventListener("click", () => {
      for (const other of buttons)
        other.setAttribute("aria-pressed", String(other === button));
      hero.className = `hero-panel c-${button.dataset.bot}`;
      stage.style.setProperty("--i", String(index));
      name.textContent = button.dataset.name;
      line.textContent = button.dataset.line;
    });
  }

  const still = window.matchMedia(
    "(prefers-reduced-motion: reduce), (pointer: coarse)",
  );
  let frame = 0;
  hero.addEventListener("pointermove", (event) => {
    if (still.matches || frame) return;
    frame = window.requestAnimationFrame(() => {
      frame = 0;
      for (const button of buttons) {
        const box = button.getBoundingClientRect();
        const x = event.clientX - (box.left + box.width / 2);
        const y = event.clientY - (box.top + box.height / 3);
        const reach = Math.hypot(x, y) || 1;
        const pull = Math.min(1, reach / 160) * 5;
        button.style.setProperty("--look-x", `${(x / reach) * pull}px`);
        button.style.setProperty("--look-y", `${(y / reach) * pull}px`);
      }
    });
  });
}

function initPlayer() {
  for (const player of document.querySelectorAll("[data-player]")) {
    const image = player.querySelector("img");
    const button = player.querySelector("[data-play]");
    const label = player.querySelector("[data-play-label]");
    const poster = image.getAttribute("src");
    button.addEventListener("click", () => {
      const playing = player.dataset.playing !== "true";
      player.dataset.playing = String(playing);
      image.src = playing ? image.dataset.demo : poster;
      label.textContent = playing ? "Stop" : "Play the demo";
    });
  }
}

initLineup();
initPlayer();
initInstallTabs();
initCopyButtons();
void hydrateGitHubStats();
