# Browser VPN tabs
Status: active

## Outcome

Each Browser tab in the Mac, Windows and Android apps can send its pages out
of WSL through NordVPN instead of the device's own network. The user asked for the
Mac on 2026-11-23. The two Mac phases are in Stable since 0.0.19, and the closing of open
tunnels when NordVPN drops (V08) is live since `a796aa2` (2026-11-26). The
[Flutter README](../../../flutter/README.md) describes the switch, and the
[development guide](../../development.md) holds the patched package, the Mac
test and how the proxy works.

On 2026-11-29 the user asked for the same switch in the Windows app (phase
W). It is built and checked on Windows against a stand-in proxy and against
a scratch copy of the backend's proxy. The backend and the installed Windows
app have it since `4cbb6ae` (2026-11-29); the check in the app is open (Next).

On 2026-12-02 the user asked for the switch on Android too, per tab as on the
desktop rather than one switch for the whole app (phase A). It is built and
its proxy is unit-tested on WSL; of a phone run the user said "phone vpn is
working" (Next).

On 2026-12-12 the user asked for sites that always use the VPN (V09): a
list in the workspace menu, the same on every device; typed addresses,
new tabs and links that reach a listed site switch the tab to VPN before the
request leaves, and a VPN tab stays on VPN.

| ID | Behaviour delivered |
| --- | --- |
| V01 | Each Browser tab on the Mac, Windows and Android has a VPN switch, off for new tabs. App tabs always use the device's own network. |
| V02 | A VPN tab's traffic, name lookups, popups and, on the Mac, PDFs shown in Relay's viewer go from the device to the Relay backend, then out of WSL through NordVPN. |
| V03 | When NordVPN in WSL is off or the route fails, a VPN tab does not load and says the VPN route failed. Nothing falls back to the device's own network. |
| V04 | VPN tabs share one browsing profile of their own (a WebKit profile; on Windows a WebView2 data folder; on Android a WebView profile); sign-ins persist and stay apart from normal tabs. |
| V05 | The switch is saved with the tab and restored on start. Switching reopens the current address in a new web view without its back history. |
| V06 | VPN tabs reach only public internet addresses. |
| V07 | The web page shows no switch; the Mac, Windows and Android apps do. |
| V08 | When NordVPN drops, the backend closes all open VPN connections within about 2 seconds and refuses new ones until it is back. |
| V09 | **VPN sites** in the workspace menu (Mac, Windows, Android) lists websites, each with its subdomains, one list for every device. A typed or picked address, or a new tab, on a listed site opens on the VPN; a normal tab's link, redirect or Back (not on Android) that enters a listed site from another site switches the tab to VPN before the request leaves, as does a page the agent shows there. Nothing switches a VPN tab off. |

V01, V03 and V04 were defaults chosen while planning; the user kept them.

## Lasting decisions

- **Route in the backend.** `server/browser-proxy.ts` answers HTTP CONNECT
  on the backend's existing port, attached in `server/index.ts`
  beside the Browser socket. No new port, forward or service. It has
  Relay's own boundary, the tailnet, and no password of its own. It also
  forwards absolute-form plain http requests, which Chromium sends instead
  of a tunnel, one request per connection, through the same gate as tunnels;
  they never reach the app.
- **VPN check.** Each tunnel passes the same NordVPN check as model calls
  (`requireNordVPN`, which honours `RELAY_VPN_CHECK=off`), before any name
  lookup. Tunnels starting together share one check. While any tunnel is
  open the check repeats every 2 seconds; a failed check closes every tunnel.
- **Name lookups** go to public name servers (`1.1.1.1`, `8.8.8.8`) through
  NordVPN, IPv4 only, because WSL's own resolver asks Windows over the home
  network.
- **Address rule.** A tunnel is refused unless every address of the name is
  public, and it connects to the address it checked, so a page cannot reach
  WSL's local services through the tab. The one exception is a local Browser
  tab's `local` login ([prototype R25](../prototype/master-plan.md)): it skips
  the VPN check and reaches only WSL's localhost, by the name
  `relay.localhost`. A request for that name without a login gets 407, which
  Mac VPN tabs answer with `vpn`.
- **Privacy.** The proxy logs no destinations.
- **New tabs.** A tab that a VPN tab's page opens is a VPN tab (V02), as
  is one opened on a listed VPN site (V09). On
  Android, where pages open no tabs, such a link loads in the VPN tab itself.
- **VPN sites.** The backend keeps the list in the data folder
  (`server/vpn-sites.ts`, `vpn-sites.json`) and puts each site in its one
  form when it is added; devices keep their last copy
  (`flutter/lib/pages/vpn_sites.dart`). The list only adds to the `vpn` input of
  `BrowserRoute.of` for typed addresses and new tabs, so shared-file and
  local addresses keep their routes. Loads a normal page starts itself pass
  its `VpnSiteGate` first: in the navigation check on the Mac and Android,
  and in the request filter on Windows, where the navigation check runs only
  after a page starts. The gate stops a load that enters a listed site from
  anywhere else, so a tab the user switched off on a listed site stays off
  within it. Before the agent shows an address in a Browser tab (its view
  command, in that tab or a new one), the workspace asks the gate whether
  it enters a listed site; if so the tab moves to VPN first and the view
  loads the address there. Restores and the VPN switch keep the tab's
  route. Rejected: sending only listed hosts through the proxy from normal
  tabs, which would keep their sign-ins in the normal profile and their
  other sites' requests on the device's network. The routes that change the
  list refuse another site's Origin, as shared folders do.
- **Mac profile and proxy.** A patched copy of `webview_flutter_wkwebview`
  3.27.2 in `flutter/packages/` gives VPN tabs a named, persistent WebKit
  profile. Swift sets that profile's proxy before the first load, and the
  PDF viewer's download uses the same proxy. The Mac's own name check is
  skipped in VPN tabs. This needs macOS 14.
- **WebRTC** is off in VPN tabs through WebKit's private
  `_setPeerConnectionEnabled:`, because the tunnel carries only TCP and
  WebRTC's UDP would show the Mac's address.
- **Windows browser and proxy.** WebView2 sets a proxy only per browser
  process, so VPN tabs share a second WebView2 browser with its own data
  folder, started with `--proxy-server` and `--proxy-bypass-list=<-loopback>`
  (`windowsProxiedPage` in `flutter/lib/pages/windows_web_view.dart`; Relay's copy
  of `webview_all_windows` adds the second browser). Windows looks up no
  names for VPN tabs, and their site icon is fetched through the proxy.
- **Windows WebRTC.** WebView2 ignores `--force-webrtc-ip-handling-policy`:
  with it, a STUN server still found Windows' own address in a VPN tab. A
  document-start script removes WebRTC in every frame before any load.
- **Android proxy and profile.** Android's WebView has one proxy setting
  for the whole app and none per profile or web view. From the first VPN
  tab until the app quits, every web view's loads go to a tab proxy inside
  the app (`flutter/lib/pages/android_vpn.dart`, in an isolate of its own), which
  answers 407 until a load carries a proxy login. Each page answers the
  login with its kind: `vpn` from a VPN tab, `direct` from any other page.
  VPN tabs share a WebView profile of their own (`VpnTabs.kt`), so a login
  cached by one kind is not reused by the other. `vpn` connections go
  unchanged to the backend's proxy, which applies the gate as for the
  desktop; `direct` ones leave from the phone. A page script removes WebRTC
  in every frame, as on Windows. A session with no VPN tab keeps the
  WebView's own networking. Rejected: a second Android process for VPN tabs
  (a cross-process web view adapter, and Android 11 against the app's
  minimum of Android 7), and sending every page through the backend (normal
  tabs would leave through WSL and fail with it).
- Rejected: NordVPN on the Mac (whole device, not per tab), a separate
  proxy program in WSL (its own port, forward and service), and on Windows
  routing each request through Dart (WebSockets, WebRTC and requests the
  package cannot pass to Dart would leave unrouted).

## Evidence

- Phase 1 (2026-11-23): `npm test` and `npm run build` passed. A scratch
  backend and the live service returned WSL's VPN address through the proxy,
  refused loopback, tailnet and home-network targets with 403, and logged no
  destinations.
- Phase 2 (2026-11-23): `flutter analyze` and `flutter test` passed. After an
  orchestrator review's three fixes, one MacBook run of
  `browser_vpn_test.dart` passed. A VPN tab's address differed from a normal
  tab's over https and plain http, WebRTC was gone from it, a closed page was
  blank at once, and a tab whose setup failed loaded nothing.
- V08 (2026-11-26): 143 backend tests passed. A scratch proxy with a stand-in
  `nordvpn` closed an open download within a second, refused the next request
  with 503 and accepted one after reconnecting. 300 real status checks 2
  seconds apart all said Connected within a second.
- By hand, reported by the user on 2026-11-26 with no problems reported:
  switching a tab both ways, a popup, a PDF, sign-in kept after a restart,
  and the VPN-down message with NordVPN in WSL off.
- Phase W (2026-11-29): `tests/browser-proxy.test.ts` passed, with plain
  http refused for loopback, the backend's own address, mixed names and
  user info, 503 without a lookup while NordVPN is down, and an open request
  closed on a drop. A scratch proxy with the real NordVPN check returned
  WSL's VPN address to curl over http and https, passed a POST body, a large
  upload with `Expect: 100-continue` and a redirect, and refused the backend
  itself. On Windows, `windows_vpn_test.dart` passed (see the development
  guide), and `windows_web_view_test.dart` still passed. A scratch Windows
  run through the scratch proxy showed WSL's VPN address in a VPN tab over
  https and plain http, different from Windows' own.
- Phase A (2026-12-02): `flutter analyze` passed, and under the guide's caps
  `android_vpn_test.dart` (a login is required; a page answers it with its
  kind; `vpn` bytes reach a stand-in backend unchanged and its 503 comes
  back; 502 with no backend; `direct` CONNECT and plain http reach a
  stand-in site, and a plain http answer always says the connection ends)
  passed, as did
  `tab_icon_test`, `web_page_test`, `address_bar_test` and `site_icon_test`.
  A release APK built on WSL in 131 s. Sent to the phone by Taildrop the
  same day, it drew "phone vpn is working" from the user.
- New tabs (2026-12-07, asked by the user): on Windows `windows_vpn_test.dart`
  passed with a clicked `target=_blank` link in a VPN page; the new tab
  was a VPN tab and its page reached only the stand-in proxy. Not re-run
  on the Mac, which hands over the route in the same Dart code; Android
  from the code only.

## Limits

- No proxy password: any tailnet device, and any local process that can
  reach the port, can send traffic out through WSL's NordVPN, and with the
  `local` login reach any port on WSL's localhost.
- NordVPN's Kill Switch is off in WSL. After a drop, open tunnels close at the
  next check, up to about 2 seconds later, or about 7 if `nordvpn status`
  hangs; until then their traffic can leave over the normal network. The user
  chose to leave this gap on 2026-11-26.
- A real NordVPN drop while a VPN tab downloads has not been tried; only the
  stand-in showed the close.
- Video calls do not work in VPN tabs.
- `RELAY_VPN_CHECK=off` makes the proxy a plain relay over WSL's network; the
  live service does not set it.
- A tunnel tries only the first address of a name, so a dead first address
  gives 502.
- Cloudflare and Google see the names VPN tabs visit, from the VPN's address.
- A switch in the first seconds, while a tab's first page is still getting
  ready, can time out after 20 s. After a tab's first page, a failing link,
  Reload or redirect shows no message, as in normal tabs. A tab that fails to
  load, at start or on a switch, keeps its address with the error and stays on
  the network the user picked. A tab the agent moves to VPN loads its own
  address again there when the agent's page does not start to load.
- The update feed does not check the macOS 14 minimum.
- On Windows a page that answers with an HTTP error, such as 404, shows the
  VPN message: WebView2 reports it as it reports a failed route, the proxy's
  own refusals (503, 403, 502) included. A load whose connection is aborted
  part way may show WebView2's error page or a read error instead, as
  WebView2 reports that abort only after the page (untested).
- Unverified on Windows: downloads and WebView2's PDF view in VPN tabs (they
  run in the proxied browser), and whether a page's DNS prefetch hints make
  WebView2 look names up itself (its own resolver bypasses Windows' DNS
  cache, so a cache check cannot tell). WebView2's own background requests
  from the VPN browser (Microsoft configuration and SmartScreen) go through
  the proxy too.
- On Windows and Android, WebRTC is removed by a page script, not by the
  engine.
- Android, unverified until the phone check: that a proxy's 407 reaches the
  page's login answer (the design rests on it), and that each WebView
  profile keeps its own proxy login. If profiles shared it, a VPN tab could
  send loads over the phone's network. Until the check passes, use VPN tabs
  on Android only for harmless sites.
- On Android, once a VPN tab has opened, normal tabs and app pages also
  pass through the in-app proxy until the app quits. Any app on the phone
  can use that proxy; it reaches nothing that phone apps cannot already
  reach over Tailscale. A plain-http page in a VPN tab that the backend
  refuses shows a blank page, not the VPN message. A request with no page
  behind it, such as a service worker's first, cannot answer the login and
  fails. WebView's Safe Browsing lookups do not go through the proxy.
- VPN sites: a switch at a link starts a new web view without the back
  history, and a form posted into a listed site is sent again as a plain
  load, without its data. Mac and Android popup windows a page opens at a
  size keep their tab's route. On Windows, a load the package cannot pass to Dart is
  not caught and loads on Windows' own network. On Android, Back and Forward
  never reach the navigation check, so they keep the tab's network.
  The list reaches a device at start, when the app returns to the front and
  when the dialog opens.

## Next

VPN sites (V09) is built and unit-tested on WSL. Still open: on Windows,
whether the request filter sees each redirect step and Back before the
request leaves, with a link and a 302 to a listed stand-in site in
`windows_vpn_test.dart`; the same in one Mac run of `browser_vpn_test.dart`;
on a real page, that an agent's view of a listed site loads on the new VPN
page; and the user's trial on the phone.

Phase W is deployed and built (`4cbb6ae`, 2026-11-29). Through the live
proxy, curl from WSL and from Windows left by WSL's NordVPN address over
https and plain http, which differs from Windows' own; plain http to the
backend itself and to a private address got 403. Still open: the same
comparison in a VPN tab of the installed app, and the user's trial of the
switch.

Phase A is merged, and the user ran its APK on the phone on 2026-12-02:
"phone vpn is working". Which of these checks that covered is not recorded,
so each stays open until the user reports it. With an IP-echo page:
a normal tab shows the phone's address; switched to VPN it shows WSL's
NordVPN address over https and plain http; a new normal tab then shows the
phone's address again; after a restart that loads the VPN tab first, a
normal tab still shows the phone's address. Also: Room opens while a VPN
tab is open; a WebRTC leak page in a VPN tab shows no phone address; with
NordVPN in WSL off the VPN tab shows the VPN message while normal tabs work;
a VPN tab's sign-in survives a restart and is absent from normal tabs;
a link in a VPN tab that would open a new tab loads in that VPN tab; and
video in a normal tab plays smoothly while a VPN tab is open.

Close the plan when the checks of Phase W, Phase A and V09 pass.
