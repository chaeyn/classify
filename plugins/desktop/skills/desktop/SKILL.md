---
description: Operate a Linux desktop with the accessibility tree, and fall back to coordinates only when the tree is empty.
---

# Desktop

Start from desktop_snapshot. Act with desktop_act and a ref from that snapshot. Pass typed text, including Hangul, as the text argument.

Use desktop_screenshot, desktop_click, desktop_drag, desktop_type, desktop_key, and desktop_scroll only when the tree is missing or the snapshot times out. Chromium canvas, Electron native dialogs, and LibreOffice Draw or Impress canvas are the usual cases.

desktop_shell runs inside the container. desktop_file_put and desktop_file_get move files between the bot folder and /home/desktop.

On a Mac the same names drive cua-driver on the host. Pass `app` on desktop_snapshot when the task names an app, such as Finder, and pass `url` when the task is a browser page. Choosing Aside for that Mac sends every desktop tool to Aside and opens browser work in an incognito window. desktop_shell, desktop_file_put, and desktop_file_get stay on the Linux desktop.

When you are running on the home server, start the desktop on the person's Mac first: `classify desktop start <bot> --device <mac>`. The same tool names then run there. desktop_task hands a browser task in plain words to Aside on that Mac and returns its report. Use it for work in the person's signed-in browser. Sending, publishing, and paying still wait for approval.

Sending, paying, deleting, or posting outside waits for approval. While the person has taken over, actions pause until they hand control back.
