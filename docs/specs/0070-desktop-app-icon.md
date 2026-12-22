# 0070 — Desktop app icon

Status: accepted.

Settings → General → App icon offers Color, Outline, and Dark outline on
macOS. Each choice shows the actual bundled artwork. Dark outline is available
as a separate choice regardless of the app theme. Use the desktop appearance
preference to remember the choice on this Mac and apply it to the Dock when the
main window loads or the selection changes. Existing preferences default to
Color.

The three icons revive the original four-character app artwork in the current
Classify line-art style. Color keeps the four character colors (orange, mint,
yellow, coral) on the dark rounded square with dark facial features. Outline
draws the same characters as dark line art on a light background. Dark outline
draws them as light line art on the dark background. Color is also the package
icon on all platforms. Finder and installed shortcuts keep the package icon.
The app does not change the bundle or sync the preference with Classify Server.

Every icon uses the macOS rounded-square shape: an 824 px continuous-corner
body on a 1024 px canvas with a thin inner outline and a soft shadow. The frame
is drawn by `scripts/app-icons.mjs` from one definition, so only the artwork in
`apps/desktop/build/app-icons/art/` differs between icons. The icons stay PNG,
because `app.dock.setIcon` cannot use an Icon Composer `.icon` file. The server,
mobile, and web icons are derived from the Color artwork.

The Dock icon shows only the chosen artwork. It never draws a bot face or an
unread sender. Unread replies and pending approvals stay in the red count
badge from `app.setBadgeCount`.

Check all choices in the settings UI, including keyboard selection and
restoration after relaunch. Verify the packaged icon formats. The script tests
check that the committed PNGs match the generator and that each body is opaque
inside the frame. Unit tests cover the icon choice.

macOS notification banners show the bot's name as the title and the app icon
as the sender icon. They do not carry the avatar as a content image yet,
because the main process has no drawn avatar when a notice arrives.
