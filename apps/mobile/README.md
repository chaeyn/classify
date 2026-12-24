# Classify Mobile

An Expo (React Native) client for Classify Server, for iPhone and Android. The phone pairs as one more `client` device, the same way the desktop app does. Classify Server needs no change. Design: spec [0072](../../docs/specs/0072-mobile-app.md).

`apps/mobile/` is not an npm workspace (`!apps/mobile` in the root `workspaces`). It has its own `package.json` and lockfile, so the root `npm ci` and checks do not install or cover it. The protocol and the shared inline-visual sanitizer come from [`packages/protocol/src`](../../packages/protocol/src) and [`packages/visualize/src`](../../packages/visualize/src) through `src/protocol/index.ts` and `src/visualize/index.ts`; there is no copy.

## Run

Node 24 or newer. From the repository root:

```sh
cd apps/mobile
npm ci
npx expo start
```

Open the QR code with Expo Go on the phone. Expo Go and the Expo CLI must be signed in to the same Expo account. `npx expo start --tunnel` reaches a phone on another network.

## Look at it without a server

The demo mode answers every call from fixtures in `src/lib/demo.ts`. From `apps/mobile`:

```sh
EXPO_PUBLIC_DEMO=1 npx expo start --web --port 8090
```

Expo web has no WebView implementation, so `visualize` blocks stay as code there.

## Reach the server from a phone

Classify Server listens on loopback by default (`127.0.0.1:8787`). From a phone, use one of:

- Tailscale: `tailscale serve --bg 8787` on the server, then `wss://<machine>.<tailnet>.ts.net` in the app.
- Cloudflare Tunnel with Access: put the service token's Client ID and Client Secret in the app's advanced pairing fields.

Then run `classify device pair "My Phone"` on the server and type the code in the app.

## Checks

From `apps/mobile`:

```sh
npm run typecheck
npm run lint
npx expo-doctor
```

From the repository root, `node --test apps/mobile/src/components/visualizeMarkdown.test.ts` covers inline visuals.

## Build

From `apps/mobile`:

- iOS on this computer: `npx expo prebuild -p ios`, then open `ios/Classify.xcworkspace` in Xcode.
- Android APK on this computer: `npx expo prebuild -p android`, then `./gradlew assembleRelease` in `android/`.
- With EAS: `npx eas-cli@latest build -p android --profile preview` makes an APK. iPhone builds need a paid Apple Developer account.

The app id is `com.chaeyn.classify`. With `APP_VARIANT=development` it is `com.chaeyn.classify.dev`, so a development build installs next to a release one: `APP_VARIANT=development npx expo run:ios --device`, or the EAS `development` profile, which sets that variable.

`ios/` and `android/` are generated and ignored. Native settings live in `app.json`; `app.config.ts` only adds the `.dev` suffix.

`react-native-webview` is a native module. After pulling a change that adds or updates it, rebuild the app with `npx expo run:ios` or `npx expo run:android`, a prebuild, or an EAS build instead of reusing an old build.

## Notifications

On iPhone, Classify Server sends notifications through APNs once its APNs key is saved. Expo Go cannot get them, so use a development or release build. The app asks for permission after pairing and registers this phone each time it connects. Settings → Notifications turns them off or hides the message preview. Android has no notifications yet.

## Layout

| Path | Content |
| --- | --- |
| `src/protocol/index.ts` | Re-exports `packages/protocol/src` |
| `src/visualize/index.ts` | Re-exports `packages/visualize/src` |
| `src/components/VisualizeBlock.tsx` | Inline `visualize` block WebView, theme palette, and height measurement |
| `src/lib/client.ts` | The WebSocket client: challenge, signed hello, replay after `lastSeq`, back-off |
| `src/lib/identity.ts` | The Ed25519 key and the pairing, in SecureStore. Disconnect deletes both |
| `src/lib/store.ts` | App state, live events, and the actions that change the server |
| `src/lib/push.ts` | Notification permission, APNs registration, the open chat sent as `push.viewing`, and taps |
| `src/lib/demo.ts` | Demo fixtures |
| `src/i18n/` | English and Korean messages |
| `src/app/` | Expo Router screens |
| `metro.config.js` | Watches `packages/protocol/src` and `packages/visualize/src`, adds the app's `node_modules` to `nodeModulesPaths`, and resolves their `./x.js` imports to `.ts` |
