# 0132. Chat in short panes

Status: accepted with the first implementation

## Reproduction and goal

With a running Worker, scroll up in a 300-message chat, paste four images, type eight lines and resize to 640 by 400. The thread collapses and the action row leaves the pane. In a fresh bot chat, edit the second of three queued messages and shrink the window. The starter shortcuts displace the editor and the composer. Both failures reproduced on the Linux renderer at 4a0bb26a4.

## Behavior

Keep a reading area and the composer controls visible. Let a long draft, multiple rows of attachments, and activity above the composer scroll within their own bounds. Keep a focused queue editor in view when the pane shrinks. Keep the empty chat and starter shortcuts together in one scrollable region. Preserve keyboard focus, draft content and the paused scroll position. Restore normal spacing and height when room returns.

## Verification and review

Run synthetic English and Korean chats with both color schemes under a virtual display. Exercise individual controls and sequences without reloading between actions. Measure visible bounds, hit targets, editor state and the actual scroll destination. Record seeds, steps and local screenshots. Exit unsuccessfully on failed checks or incomplete runs. A Codex reviewer opens the images, checks spacing, contrast and hierarchy against DESIGN.md and records observations separately. Never include real chat data or publish screenshots. No changes to storage, authentication, network APIs or model dependencies.

## Running the checks

Build with `npm run build -w @chaeyn/classify-desktop` and run `xvfb-run -a npm run ui:stress` on Linux with Korean fonts available to temporary HOME directories. Each invocation creates a private run folder under `.ui-audit/stress`. Set `CLASSIFY_STRESS_DIR` to change the parent and `CLASSIFY_STRESS_SEED` to replay a resize sequence. The default seed is 132.

The suite records 64 captures. It combines both languages and both themes with zero, one, four and eight images across four draft flows. Four more flows resize a focused queue editor. Review the desktop, short, overflow, jump and restore steps, the original screenshots for any findings, and a contact sheet of the remaining shots. Record visual review separately from the exit code. A missing report, incomplete sequence or unreachable control requires investigation.

## Desktop review

Prioritize 1512 by 982, 1800 by 1169 and 3840 by 2160 CSS pixels. Keep 640 by 400 for regression coverage. In the empty chat align the four starter actions by column and use the existing icons, hover surfaces and spacing. Match the disclosure cue of the Worker list to the work trace. Verify pointer open and close with normal motion as well as immediate changes with reduced motion or keyboard input.

Run `xvfb-run -a npm run ui:motion` after the same build. Each desktop profile exercises open and close by pointer, Space key and reduced-motion pointer. The probe pauses motion at half of its declared duration, captures the Worker area, resumes it and checks the final height and expanded state. It saves 18 crops and a JSON report under `.ui-audit/motion` or `CLASSIFY_MOTION_DIR`.
