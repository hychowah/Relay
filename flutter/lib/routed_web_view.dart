import 'dart:io';

import 'package:flutter/services.dart';
import 'package:webview_flutter/webview_flutter.dart';
import 'package:webview_flutter_wkwebview/webview_flutter_wkwebview.dart';

import 'android_vpn.dart';
import 'browser_route.dart';
import 'windows_web_view.dart';

const _browserChannel = MethodChannel('app.relay/browser');

/// The WebKit profile (website data store) that all VPN tabs share, apart
/// from the default one that normal tabs use.
const _vpnProfile = '836fe52c-c91b-4d73-8100-c001c828f21e';

/// The web view for a Browser page on [route]. On macOS a VPN page gets the
/// VPN tabs' own WebKit profile, and WebKit's popup blocker stays on (it
/// lets scripts open windows without a user action unless told otherwise).
/// On Windows a VPN page runs in a WebView2 browser of its own whose every
/// load goes to [relayOrigin]'s proxy ([windowsProxiedPage]).
WebViewController routedController(BrowserRoute route, Uri relayOrigin) =>
    Platform.isMacOS
    ? WebViewController.fromPlatformCreationParams(
        WebKitWebViewControllerCreationParams(
          javaScriptCanOpenWindowsAutomatically: false,
          websiteDataStoreIdentifier: route == BrowserRoute.vpn
              ? _vpnProfile
              : null,
        ),
      )
    : Platform.isWindows && route == BrowserRoute.vpn
    ? WebViewController.fromPlatformCreationParams(
        windowsProxiedPage(relayOrigin),
      )
    : WebViewController();

/// Sets up [controller]'s route before its page loads anything, and throws
/// when it cannot; such a page must load nothing. On macOS every load of the
/// VPN profile, popups' too, tunnels through [relayOrigin]'s backend, which
/// sends it out of WSL through NordVPN, and WebRTC is off (see
/// MainFlutterWindow.swift). On Android [routeVpnTabOnAndroid] routes it; on
/// Windows [routedController] already did.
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
    });
  } else if (Platform.isAndroid) {
    await routeVpnTabOnAndroid(controller, relayOrigin);
  }
}

/// The route of a page in the WebKit [profile] the Mac window names for a
/// popup or a download; null is the default profile.
BrowserRoute routeOfProfile(String? profile) =>
    profile?.toLowerCase() == _vpnProfile
    ? BrowserRoute.vpn
    : BrowserRoute.device;
