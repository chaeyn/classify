# Maru Mobile

An Expo (React Native) client for Maru Server, for iPhone and Android. The phone pairs as one more `client` device, the same way the desktop app does. Maru Server needs no change. Design: spec [0072](../docs/specs/0072-mobile-app.md).

`mobile/` is not an npm workspace. It has its own `package.json` and lockfile, so the root `npm ci` does not install Expo or React Native. The protocol comes from [`packages/protocol/src`](../packages/protocol/src) through `src/protocol/index.ts`; there is no copy.

## Run

Node 24 or newer.

```sh
cd mobile
npm ci
npx expo start
```

Open the QR code with Expo Go on the phone. Expo Go and the Expo CLI must be signed in to the same Expo account. `npx expo start --tunnel` reaches a phone on another network.

## Look at it without a server

The demo mode answers every call from fixtures in `src/lib/demo.ts`:

```sh
EXPO_PUBLIC_DEMO=1 npx expo start --web --port 8090
```

## Reach the server from a phone

Maru Server listens on loopback by default (`127.0.0.1:8787`). From a phone, use one of:

- Tailscale: `tailscale serve --bg 8787` on the server, then `wss://<machine>.<tailnet>.ts.net` in the app.
- Cloudflare Tunnel with Access: put the service token's Client ID and Client Secret in the app's advanced pairing fields.

Then run `maru device pair "My Phone"` on the server and type the code in the app.

## Checks

```sh
npm run typecheck
npm run lint
npx expo-doctor
```

## Build

- iOS on this computer: `npx expo prebuild -p ios`, then open `ios/Classify.xcworkspace` in Xcode.
- Android APK on this computer: `npx expo prebuild -p android`, then `./gradlew assembleRelease` in `android/`.
- With EAS: `npx eas-cli@latest build -p android --profile preview` makes an APK. iPhone builds need a paid Apple Developer account.

The app id is `com.chaeyn.classify`. With `APP_VARIANT=development` it is `com.chaeyn.classify.dev`, so a development build installs next to a release one: `APP_VARIANT=development npx expo run:ios --device`, or the EAS `development` profile, which sets that variable.

`ios/` and `android/` are generated and ignored. Native settings live in `app.json`; `app.config.ts` adds the `.dev` suffix and registers the local config plugins in `plugins/`. `plugins/with-ios-app-delegate-fix.ts` removes the legacy `sourceURL(for bridge:)` override that Expo SDK 58 prebuild writes into `AppDelegate.swift`, which react-native 0.89 no longer compiles. Prebuild applies the plugin automatically; do not edit the generated file by hand.

## Notifications

On iPhone, Maru Server sends notifications through APNs once its APNs key is saved. Expo Go cannot get them, so use a development or release build. The app asks for permission after pairing and registers this phone each time it connects. Settings → Notifications turns them off or hides the message preview. Android has no notifications yet.

## Layout

| Path | Content |
| --- | --- |
| `src/protocol/index.ts` | Re-exports `packages/protocol/src` |
| `src/lib/client.ts` | The WebSocket client: challenge, signed hello, replay after `lastSeq`, back-off |
| `src/lib/identity.ts` | The Ed25519 key and the pairing, in SecureStore. Disconnect deletes both |
| `src/lib/store.ts` | App state, live events, and the actions that change the server |
| `src/lib/push.ts` | Notification permission, APNs registration, the open chat sent as `push.viewing`, and taps |
| `src/lib/demo.ts` | Demo fixtures |
| `src/i18n/` | English and Korean messages |
| `src/app/` | Expo Router screens |
| `metro.config.js` | Watches `packages/protocol/src` and resolves its `./x.js` imports to `.ts` |
