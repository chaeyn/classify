# Vendored service marks

These SVGs identify a service in the desktop app. The path geometry is copied
unmodified. Grey settings marks use `currentColor`, which the app paints with
the `icon/secondary` token. Colour app marks keep the published brand colours.
The renderer uses the primary text colour for Apple and GitHub in dark mode.
No file loads an image from the network.

## Official app marks

- `apps/figma.svg` is Figma's full-colour icon from the brand asset pack linked on the Figma trademark guidelines (pack dated 2024-08-28). Path data is unmodified. The viewBox is cropped to the icon so the five shapes stay readable at 32px. Used only to identify Figma.
- `apps/gmail.svg`, `apps/google-calendar.svg`, and `apps/google-drive.svg` are the public-domain traces of Google's published icons on Wikimedia Commons: `File:Gmail icon (2020).svg` (from Google's product lockup), `File:Google Calendar icon (2020).svg`, and `File:Google Drive icon (2020).svg`. Geometry unmodified.
- `apps/google-docs.svg`, `apps/google-sheets.svg`, and `apps/google-slides.svg` are the public-domain traces of Google's published icons on Wikimedia Commons: `File:Google Docs 2020 Logo.svg`, `File:Google Sheets 2020 Logo.svg`, and `File:Google Slides 2020 Logo.svg`. Geometry unmodified; the Docs and Slides files replace `<style>` classes with inline `fill` attributes.
- `apps/slack.svg` is the public-domain `File:Slack icon 2019.svg` on Wikimedia Commons, taken from Slack's logo pack. Path data is unmodified. The file has width and height and no viewBox; the renderer adds `viewBox="0 0 127 127"` so the mark scales.
- `apps/flow.svg` is the app icon from the header logo on Flow's own site (flow.team), read 2026-11-26. Path data is unmodified. The wordmark is left out and the viewBox is cropped to the icon. Used only to identify Flow.
- `apps/notion.svg` is the public-domain `File:Notion-logo.svg` on Wikimedia Commons, from Notion's published mark. Geometry unmodified.
- GitHub and Cloudflare stay on Simple Icons. Those vendors do not license the logo file for redistribution.
- `apps/icloud.svg`, `apps/apple.svg`, and `apps/google.svg` are Simple Icons marks in their published brand colour. Apple does not license its app icons for redistribution, so iCloud's parts (Mail, Calendar, Reminders, Contacts), iPhone, and Mac show the Apple mark, and a Google product with no logo file shows the Google mark.

## Simple Icons

[Simple Icons](https://github.com/simple-icons/simple-icons) is CC0-1.0.

- 16.38.1: Claude, Cursor (`provider/grok-build.svg`, the Grok Build mark), Google Gemini, GitHub Copilot, OpenRouter, Google, GitHub, Cloudflare, iCloud, and Apple.
- 15.22.0: OpenAI. Later Simple Icons releases dropped this icon. The CC0 dedication on 15.22.0 still applies.

## Lobe Icons

[lobehub/lobe-icons](https://github.com/lobehub/lobe-icons) at `05260484d9f4de68f90cc87a634ae68fa4043efd`, MIT.
The Grok, Kiro, Qwen, OpenCode, and Pi mono paths are from `src/Grok/components/Mono.tsx`, `src/Kiro/components/Mono.tsx`, `src/Qwen/components/Mono.tsx`, `src/OpenCode/components/Mono.tsx`, and `src/Pi/components/Mono.tsx` at `05260484d9f4de68f90cc87a634ae68fa4043efd`.
The Codex mono path is from `src/Codex/components/Mono.tsx` at `76572852a461e40c162d44c0b7c501dcf2b08fdb`.
The license is `LICENSE-lobehub.txt`.

## Augment Code

`provider/auggie.svg` is the published favicon from the Augment Code site, used only to identify Auggie.
The paths are unmodified. The fill is `currentColor` so a settings row can use `icon/secondary`.

## Original

`provider/compatible.svg` is an original key drawing for an OpenAI-compatible endpoint. It is not a vendor logo.
