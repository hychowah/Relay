import 'package:flutter/foundation.dart';

/// A WebView2 browser of its own: its own browser process, started with
/// [additionalArguments] (Chromium switches such as `--proxy-server`), and its
/// own data in [userDataPath]. Web views given the same path and arguments
/// share it; it starts with the first of them. WebView2 refuses a second
/// environment on a data folder already in use with other arguments, and its
/// web view fails.
@immutable
class WindowsWebViewEnvironment {
  const WindowsWebViewEnvironment(this.userDataPath, this.additionalArguments);

  final String userDataPath;
  final String additionalArguments;
}
