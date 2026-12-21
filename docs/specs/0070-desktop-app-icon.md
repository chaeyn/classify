# 0070 — Desktop app icon

Status: accepted.

The desktop app uses one package icon at `apps/desktop/build/icon.png`
everywhere. Settings has no app icon choices, and the Dock always shows the
package icon on macOS. An appearance preference saved by an older version may
still contain an `appIcon` field. The app ignores it on load and drops it the
next time it saves appearance settings. The app does not change the bundle or
sync the preference with Maru Server.

The desktop icon is a 1024 × 1024 RGBA PNG that follows the macOS icon grid: a
rounded-square body centred inside a transparent margin, a thin inner outline
around the body, and a soft shadow below the body inside the canvas. The server
icon is byte-identical to it. The mobile app uses the same Classify artwork as
a 1024 px RGB full-bleed icon, with derived splash, favicon, and Android
adaptive layers. The web favicons, touch icon, and header mark are downscaled
from the mobile icon. The icons stay PNG because each platform package expects
a PNG asset at its own size.

The Dock icon shows only the package artwork. It never draws a bot face or an
unread sender. Unread replies and pending approvals stay in the red count
badge from `app.setBadgeCount`.

Check the packaged icon formats. `scripts/app-icons.test.mjs` checks the
committed icon assets for their required PNG formats and geometry, including
the desktop transparent corners, opaque body, and shadow below the body.
Appearance tests check that a saved `appIcon` value is ignored on load and that
appearance writes store only theme and material.

macOS notification banners show the bot's name as the title and the app icon
as the sender icon. They do not carry the avatar as a content image yet,
because the main process has no drawn avatar when a notice arrives.
