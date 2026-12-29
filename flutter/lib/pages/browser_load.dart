import 'dart:async';

/// Requesting another page does not replace the document on screen. Between
/// letting a user use a slow document and its real finish, either document
/// can answer a read, even after the web view reports the next start.
class BrowserLoad {
  BrowserLoad({this.onRetained});

  /// A provisional start can hide or interrupt the displayed page's finish.
  /// Read that page again only if it is the document that was retained.
  final void Function(BrowserFinish)? onRetained;

  BrowserRequest? _request;
  _Document? _shown;
  String? _address;
  int _start = 0, _retired = 0;
  bool _closed = false, _kept = false, _restoring = false;

  bool get kept => _kept;
  bool get released => _shown?.start == _start;

  /// Only the first address already counted by a restore skips history.
  bool takeRestore() {
    final restored = _restoring;
    _restoring = false;
    return restored;
  }

  BrowserRequest request(
    String target, {
    required String before,
    bool restoring = false,
    bool agent = false,
    bool loading = false,
    bool failed = false,
  }) {
    _kept = false;
    _restoring = restoring;
    final destination = _site(target);
    final full = _site(target, fragment: true);
    _address = _site(before);
    return _request = BrowserRequest._(
      this,
      _address,
      destination,
      destination == _address && full != _site(before, fragment: true)
          ? full
          : null,
      !agent && !loading && !failed && destination != _address,
    );
  }

  void started(String url) {
    _start++;
    _address = _site(url);
    final addresses = _shown?.addresses;
    if (_address != addresses?.first) addresses?.remove(_address);
  }

  void addressChanged(String url) {
    _address = _site(url);
    if (released && _shown!.request == _request && _address != null) {
      _shown!.addresses.add(_address!);
    }
  }

  /// Without an outstanding early return, even a finish without a start
  /// (for example a fragment change) finishes the current request as usual.
  BrowserFinish finishing(String url) => BrowserFinish._(this, _site(url));

  /// Bind the download to its request before asking for the retained URL.
  bool Function() keep() {
    final request = _request;
    _kept = true;
    return () {
      if (_closed || request != _request) return false;
      _retained();
      request?._settle();
      return true;
    };
  }

  // A provisional start that became a download or was cancelled need not
  // have replaced the document. Its original finish can still arrive.
  void _retained() {
    final shown = _shown;
    if (shown == null || released || _closed) return;
    shown.start = _start;
    onRetained?.call(BrowserFinish._(this, null, true));
  }

  /// WebKit also cancels superseded loads during redirects. Never settle a
  /// waiter on that signal. Only recover a previously released document.
  void webKitCancelled(String? url) {
    if (_shown != null && (url == null || _site(url) == _address)) _retained();
  }

  void _retire() {
    _shown = null;
    _retired++;
  }

  bool cancel(Object error) {
    if (_request?._settle(error) != true) return false;
    _retained();
    return true;
  }

  bool fail(Object error, {String? url}) {
    final shown = _shown;
    final address = _site(url);
    // A native link has a start but no request. Before a start only
    // the requested target can distinguish a replacement from the page.
    final candidate = released ? _request?._target : _address;
    final ownFailure = released && _request!._done.isCompleted;
    if (shown != null &&
        !ownFailure &&
        shown.addresses.contains(address) &&
        address != candidate) {
      return false;
    }
    if (ownFailure) {
      _retire();
    } else {
      _retained();
    }
    _request?._settle(error);
    return true;
  }

  void close() {
    _closed = true;
    _request?._settle();
  }

  static String? _site(Object? url, {bool fragment = false}) {
    if (url is! String) return null;
    final uri = Uri.tryParse(url);
    if (uri == null ||
        !['http', 'https'].contains(uri.scheme) ||
        uri.host.isEmpty) {
      return null;
    }
    final page = uri.path.isEmpty ? uri.replace(path: '/') : uri;
    return (fragment ? page : page.removeFragment()).toString();
  }
}

class _Document {
  _Document(this.request, String address, this.mark, this.start)
    : addresses = {address};
  final BrowserRequest request;
  final Set<String> addresses;
  final String? mark;
  bool finishSeen = false;
  int start;
}

class BrowserRequest {
  BrowserRequest._(
    this._load,
    this._before,
    this._target,
    this._fragment,
    this._canCheck,
  );
  final BrowserLoad _load;
  final bool _canCheck;
  final String? _before, _target, _fragment;
  final int _asked = DateTime.now().millisecondsSinceEpoch;
  final _done = Completer<String?>();

  bool _settle([Object? error]) {
    if (_done.isCompleted) return false;
    if (error == null) {
      _done.complete();
    } else {
      _done.completeError(error);
    }
    return true;
  }

  /// Only an early return supplies a title. A real finish or failure during
  /// the probe still decides the result.
  Future<String?> wait(
    Future<Object?> Function() probe, {
    Object? timeoutError,
  }) {
    const limit = Duration(seconds: 30);
    return _done.future.timeout(
      limit,
      onTimeout: () async {
        final address = _load._address;
        final start = _load._start;
        if (_canCheck &&
            address != null &&
            address != _before &&
            _load._request == this) {
          Object? reply;
          try {
            reply = await probe().timeout(const Duration(seconds: 1));
          } catch (_) {
            // An unavailable document cannot confirm the load.
          }
          if (_done.isCompleted) return _done.future;
          if (_load._request == this &&
              _load._start == start &&
              _load._address == address &&
              reply is Map &&
              BrowserLoad._site(reply['address']) == address &&
              (reply['state'] == 'interactive' ||
                  reply['state'] == 'complete')) {
            final origin = reply['timeOrigin'];
            // A site can move the old document to another URL while we wait.
            // WebKit rounds the wall-clock conversion to milliseconds.
            // Allow one rounding tick here. Identity uses only the mark.
            if (_before == null || origin is! num || origin + 1 >= _asked) {
              final mark = reply['mark'];
              _load._shown = _Document(
                this,
                address,
                mark is String && mark.isNotEmpty ? mark : null,
                start,
              );
              _load.takeRestore();
              _settle();
              return reply['title'] is String ? reply['title'] as String : '';
            }
          }
        }
        throw timeoutError ?? TimeoutException('Future not completed', limit);
      },
    );
  }
}

/// The web view's finish URL can already name the next page. Authorize the
/// read before publishing its contents and settle only the matching wait.
class BrowserFinish {
  BrowserFinish._(this._load, this._url, [this._retained = false])
    : _start = _load._start,
      _request = _load._request,
      _shown = _load._shown,
      _retired = _load._retired;

  final BrowserLoad _load;
  final String? _url;
  final bool _retained;
  final int _start, _retired;
  final BrowserRequest? _request;
  final _Document? _shown;
  BrowserRequest? _destination;

  bool get current {
    if (_load._closed || _retained && _shown != _load._shown) return false;
    if (_retired == _load._retired) {
      return _load._shown == null || _start == _load._start;
    }
    // A finished release invalidates its own outstanding reads, including
    // ones begun before the deadline. A replacement may already be reading
    // its own finish without having sent a start.
    final waiter = _destination ?? _request;
    return _start == _load._start &&
        waiter == _load._request &&
        waiter?._done.isCompleted == false;
  }

  bool accepts(String url, Object? mark) {
    if (!current) return false;
    final shown = _shown ?? _load._shown;
    if (shown == null) return true;
    final address = BrowserLoad._site(url);
    // A window keeps its mark across changes of address. Clocks cannot
    // identify it: WebKit may report a different time origin on every read.
    // A finish read can capture the document before its own deadline
    // probe sets the mark, then wait for the native selection.
    final beforeMark =
        _shown == null &&
        _request == shown.request &&
        mark == '' &&
        shown.addresses.contains(address);
    final previous = mark is String && shown.mark != null
        ? mark == shown.mark || beforeMark
        : shown.addresses.contains(address) &&
              (address != _load._address ||
                  _load.released && address != _request?._target);
    if (_retained && !previous) return false;
    if (previous) {
      if (!_retained) shown.finishSeen = true;
      // A fragment can finish without a start. Its own read may still
      // be pending when the document's original finish retires the release.
      final section = _request?._fragment;
      if (!_retained &&
          section != null &&
          _request == _load._request &&
          section == BrowserLoad._site(url, fragment: true)) {
        _destination = _request;
      } else {
        if (!_load.released) return false;
        _destination = shown.request;
      }
    } else {
      if (_request != _load._request ||
          shown.addresses.contains(_url) && _url != _load._address) {
        return false;
      }
      _destination = _request;
    }
    return true;
  }

  void complete() {
    if (!current) return;
    if (_load._shown == null) {
      _load._request?._settle();
    } else {
      // A recovery read may precede the real finish. It never satisfies
      // a navigation, and the real finish still belongs to this document.
      if (_retained && !_load._shown!.finishSeen) return;
      _load._retire();
      (_destination ?? _request)?._settle();
    }
  }

  bool fail(Object error) {
    if (!current || _retained) return false;
    if (_load._shown == null) return _load.fail(error);
    if (_destination != null) {
      _load._retire();
      if (_destination != _load._request) return false;
      _destination!._settle(error);
      return true;
    }
    if (_request != _load._request) return false;
    if (_start > _load._shown!.start) _load._retire();
    return _load.fail(error, url: _url);
  }
}
