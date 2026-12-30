import 'dart:io';

import 'package:flutter/services.dart';
import 'package:webview_flutter/webview_flutter.dart';
import 'package:webview_flutter_wkwebview/webview_flutter_wkwebview.dart';

import 'android_vpn.dart';
import 'browser_route.dart';
import 'windows_web_view.dart';

const _browserChannel = MethodChannel('app.relay/browser');

/// The WebKit profiles (website data stores) that all VPN tabs, and all
/// local tabs, share, apart from the default one that normal tabs use. A
/// profile holds its tabs' proxy, so no other tab's loads use its login.
const _vpnProfile = '836fe52c-c91b-4d73-8100-c001c828f21e';
const _localProfile = '2da861ac-8866-44a3-b07a-fc8910ed5edb';

/// The web view for a Browser page on [route]. On macOS a VPN or local page
/// gets its route's own WebKit profile, and WebKit's popup blocker stays on
/// (it lets scripts open windows without a user action unless told
/// otherwise). On Windows a VPN page runs in a WebView2 browser of its own
/// whose every load goes to [relayOrigin]'s proxy ([windowsProxiedPage]); a
/// local page loads directly, as a normal one does.
WebViewController routedController(BrowserRoute route, Uri relayOrigin) =>
    Platform.isMacOS
    ? WebViewController.fromPlatformCreationParams(
        WebKitWebViewControllerCreationParams(
          javaScriptCanOpenWindowsAutomatically: false,
          websiteDataStoreIdentifier: switch (route) {
            BrowserRoute.device => null,
            BrowserRoute.vpn => _vpnProfile,
            BrowserRoute.local => _localProfile,
          },
        ),
      )
    : Platform.isWindows && route == BrowserRoute.vpn
    ? WebViewController.fromPlatformCreationParams(
        windowsProxiedPage(relayOrigin),
      )
    : WebViewController();

/// Sets up [controller]'s route before its page loads anything, and throws
/// when it cannot; such a page must load nothing. On macOS every load of a
/// VPN or local profile, popups' too, tunnels through [relayOrigin]'s
/// backend (see MainFlutterWindow.swift). Each answers the backend's 407 with
/// its route's proxy login (server/browser-proxy.ts): `vpn`, whose loads leave
/// WSL through NordVPN, with WebRTC off, or `local`, which reaches only the
/// backend computer's localhost. A profile without a login would never finish
/// a load the backend asks a login for. On Android [routeTabOnAndroid]
/// routes a VPN or local page; on Windows [routedController] already did.
Future<void> routeWebView(
  WebViewController controller,
  BrowserRoute route,
  Uri relayOrigin,
) async {
  if (route == BrowserRoute.device) return;
  if (Platform.isMacOS) {
    await _browserChannel.invokeMethod<void>('proxyPage', {
      'view':
          (controller.platform as WebKitWebViewController).webViewIdentifier,
      'host': relayOrigin.host,
      'port': relayOrigin.port,
      'login': route == BrowserRoute.local ? 'local' : 'vpn',
      'webRtc': route == BrowserRoute.local,
    });
  } else if (Platform.isAndroid) {
    await routeTabOnAndroid(controller, route, relayOrigin);
  }
}

/// The route of a page in the WebKit [profile] the Mac window names for a
/// popup or a download, or in the WebView profile Android names for a popup
/// (`vpn` or `local`, see VpnTabs.kt); null is the default profile.
BrowserRoute routeOfProfile(String? profile) =>
    switch (profile?.toLowerCase()) {
      _vpnProfile || 'vpn' => BrowserRoute.vpn,
      _localProfile || 'local' => BrowserRoute.local,
      _ => BrowserRoute.device,
    };
