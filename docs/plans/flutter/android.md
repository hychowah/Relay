# Flutter Android test build

On 2026-11-30 the user asked to start Android work, after an investigation of
what it would take. Step 1 is a test APK of the existing client for a phone:
chat, tabs and app pages, with the phone layout below 900 px wide, where chat
is a sheet over the page (R01). It changes R01's deferral of phone work.

## Decisions

- **Build on WSL**, beside the running services, under memory and CPU caps
  and with a small Gradle heap ([development guide](../../development.md#android-test-build)).
  WSL already holds the Flutter SDK; the JDK and Android SDK went into the
  user's home, outside the repository.
- **One test APK**: a release build for 64-bit ARM, signed with this PC's
  debug key and installed by hand. A release key, an app store and an
  Android updater wait until a phone build is worth keeping.
- **No Android code yet.** The client already checks for macOS or Windows
  before each desktop feature, and every plugin it uses has an Android
  version, so the first build changed no Dart.
- **No bar over the page while idle** (the user's choice on 2026-11-30, after
  the first phone run, where the "Open conversation" bar covered the bottom
  of the screen). With chat closed, narrow layouts show only a slim progress
  line with Stop while the agent works (R20); chat opens from the toolbar's
  chat button or that line.

## Off on Android

The desktop-only features: VPN tabs (they open as normal tabs), ad blocking,
downloads, Browser history, form filling (the agent is told only the desktop
app fills forms), region screenshots, unloading hidden tabs, tab hover cards
and self-updating (install each APK by hand).

## Known gaps

Found by reading the code; none is tested on a phone.

- **PDFs.** Android's WebView shows no PDF. The Mac has its own viewer and
  WebView2 has one built in, so Research PDF reports will not show.
- **File inputs.** `<input type="file">` needs webview_flutter_android's
  file chooser callback, which Relay does not set.
- **Touch.** Tab dragging, the split view and menus were built for a mouse.
  Sign-in popups and the on-screen keyboard over chat are unchecked.

## Evidence

On 2026-11-30, on WSL from `main` at `e3095a5` plus the Gradle settings, the
development guide's command built a 20.7 MB release APK in about two minutes
with Gradle's caches filled; the first build, downloading the NDK and SDK
parts, was killed at a 4 GB cap. The APK targets SDK 36 (minimum 24), carries
the Flutter engine for 64-bit ARM only, verifies as signed with the debug key
and has the `relay.appUrl` address built in. That address answered
`/api/config` with 200 from Windows through Tailscale. No Gradle or Kotlin
process remained after the build. Sent to the user's phone by Taildrop, it
installed and ran ("ran it"); the user reported only the bar above. The
progress line has widget tests; whether it was seen on the phone is not
recorded.

Of the second APK (no bar while idle), the user said "seems good"
(2026-12-01). Which checks of Next item 1 that covered is not recorded.

## Next

1. On the phone, with Tailscale on, check the progress line while the agent
   works, that chat sends and replies, that Room and Research open in tabs,
   and how the chat sheet and keyboard behave.
2. Then decide with the user which gaps to close first.
