import 'dart:async';
import 'dart:convert';
import 'dart:io' show SocketException;
import 'dart:typed_data';

import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:relay_flutter/pages/browser_route.dart';
import 'package:relay_flutter/relay_api.dart';
import 'package:relay_flutter/pages/vpn_sites.dart';
import 'package:relay_flutter/workspace.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'fake_page.dart';

const apps = [
  {'id': 'browser', 'name': 'Browser', 'description': 'Web pages'},
  {
    'id': 'room-layout',
    'name': 'Room layout',
    'description': 'Furniture',
    'protocolVersion': 2,
  },
  {'id': 'research', 'name': 'Research', 'description': 'Reports'},
];
const deskReport = {
  'appId': 'research',
  'resourceId': 'desk',
  'revision': '1',
  'title': 'Desk report',
};

class Fixture {
  Fixture({
    Json? session,
    Uint8List? Function(String id)? keptIcon,
    bool newestTabFirst = false,
    SharedPreferences? vpnPrefs,
    WorkspaceTab? Function(Uri url, BrowserRoute route)? openTabShowing,
  }) {
    final api = RelayApi(
      Uri.parse('http://localhost:3250'),
      client: MockClient((request) async {
        final path = request.url.path;
        if (service?.call(request) case final answer?) return answer;
        if (path == '/api/config') {
          if (offline) return http.Response('Offline', 503);
          await holdConfig?.future;
          return reply({'apps': configApps});
        }
        if (path == '/api/bots' || path == '/api/projects') return reply([]);
        if (path.endsWith('/report')) {
          return reply({'source': deskReport, 'sections': []});
        }
        if (path == '/api/app-servers') return reply([]);
        // The workspace menu's dialogs, each with nothing saved yet.
        if (path == '/api/memories') return reply(memories);
        if (path == '/api/stored-data') return reply([]);
        if (path == '/api/settings/folders') return reply({'folders': []});
        if (path == '/api/settings/vpn-sites') {
          return reply({'sites': vpnSites});
        }
        if (path == '/api/settings/provider') {
          return reply({
            'mode': 'deepseek',
            'hasKey': false,
            'keyStatus': 'key-gate holds no DeepSeek key',
          });
        }
        if (path.endsWith('/search')) return reply([]);
        if (path == '/api/bug-reports' && request.method == 'GET') {
          return reply([]);
        }
        if (path.endsWith('/icon')) {
          if (iconsDown) return http.Response('App down', 502);
          final icon = appIcons[request.url.pathSegments[2]];
          return http.Response.bytes(icon ?? [], icon == null ? 404 : 200);
        }
        if (path.contains('/view')) await holdView?.future;
        if (path.contains('/view') && appDown) {
          return http.Response(jsonEncode({'error': 'App is down.'}), 502);
        }
        if (path.contains('/view')) {
          return reply({
            'url': 'http://localhost:3252/_relay/view?token=x',
            'origin': 'http://localhost:3252',
            'native': true,
          });
        }
        if (path.endsWith('/ack')) {
          acks.add(jsonDecode(request.body) as Json);
          return reply({});
        }
        if (path.endsWith('/messages')) {
          if (failSend) return http.Response('Send failed', 500);
          sentTo = path;
          sent = jsonDecode(request.body) as Json;
          return reply({'id': 'run'});
        }
        if (path == '/api/conversations') {
          if (request.method == 'GET') return reply(conversations);
          return reply({'id': 'conversation'});
        }
        if (path.startsWith('/api/browser-history')) {
          if (request.method != 'GET') {
            history.add('${request.method} $path ${request.body}'.trim());
            return http.Response('', 204);
          }
          final q = request.url.queryParameters['q']!;
          history.add('suggest $q');
          await holdHistory[q]?.future;
          final pages = historyPages;
          if (pages == null) return http.Response('Not found', 404);
          return reply([
            for (final page in pages)
              if ('${page['url']} ${page['title']}'.toLowerCase().contains(
                q.toLowerCase(),
              ))
                page,
          ]);
        }
        if (path == '/api/current-conversation') {
          if (request.method == 'GET') {
            // The answer is the value when asked, however late it comes.
            final value = current;
            await holdCurrent?.future;
            return reply({'id': value});
          }
          current = (jsonDecode(request.body) as Json)['id'] as String;
          return http.Response('', 204);
        }
        if (path == '/api/devices') return reply(devices);
        if (path.endsWith('/forward')) return reply({'id': 'forwarded'});
        if (path == '/api/desktop/busy') {
          if (desktopUnreachable) {
            throw const SocketException('Connection refused');
          }
          return reply({'busy': desktopBusy});
        }
        if (path == '/api/bug-reports') {
          if (offline) return http.Response('Offline', 503);
          bugReport = jsonDecode(request.body) as Json;
          return reply({'id': 'report', 'file': 'bug-reports/report.json'});
        }
        // A file a tool result left; its body names what was asked for.
        if (path.endsWith('/file')) return http.Response(path, 200);
        final state = {
          'messages': messages,
          'runs': List.of(runs),
          'tools': tools,
          'commands': commands,
        };
        if (failSnapshot) return http.Response('Snapshot failed', 500);
        await holdSnapshot?.future;
        return reply(state);
      }),
    );
    w = Workspace(
      api: api,
      deviceId: 'device',
      pendingSession: session,
      keptIcon: keptIcon,
      storeSession: (session) async {
        if (failStore) throw StateError('Store failed');
        stored.add(session);
      },
      pages: (spec, changed) {
        final page = FakePage(spec, changed);
        if (failRoomRestore && spec.appId == 'room-layout') {
          page.result = {'status': 'failed', 'error': 'Unavailable'};
        }
        page.loading = holdPages;
        // As a real page reports its start page while it gets ready.
        if (reportStartPage) scheduleMicrotask(() => changed(true));
        pages.add(page);
        return page;
      },
      saveConversation: (_) async {},
      newestTabFirst: newestTabFirst,
      saveNewestTabFirst: (value) async => savedNewestFirst.add(value),
      openTabShowing: openTabShowing,
      vpnSites: vpnPrefs == null ? null : VpnSites(api, vpnPrefs),
    );
  }
  // A test's own answers, before the ones above.
  FutureOr<http.Response>? Function(http.Request request)? service;
  // The server's VPN sites.
  List<String> vpnSites = [];
  final savedNewestFirst = <bool>[];
  // The server's conversation last opened on any device, and each device's
  // saved tabs as the server lists them.
  String? current, sentTo;
  Completer<void>? holdCurrent;
  List<Json> devices = [];
  bool offline = false, failRoomRestore = false, appDown = false;
  bool reportStartPage = false;
  bool failSnapshot = false, failSend = false, failStore = false;
  // The server's answer when an update asks whether a reply still runs.
  bool desktopBusy = false, desktopUnreachable = false;
  List<Json> memories = [];
  List<Json> configApps = [...apps];
  // The icon the service answers with for each app id, and whether it cannot
  // reach the apps now.
  Map<String, List<int>> appIcons = {};
  bool iconsDown = false;
  late Workspace w;
  final pages = <FakePage>[];
  final acks = <Json>[];
  final stored = <Json>[];
  List<Json> commands = [], messages = [], runs = [], tools = [];
  // The conversations conversation history lists.
  List<Json> conversations = [];
  Completer<void>? holdConfig, holdSnapshot, holdPages, holdView;
  Json? sent, bugReport;
  // The server's browsing history: its calls, and pages already ranked;
  // null pages stand for an older backend without history.
  final history = <String>[];
  final holdHistory = <String, Completer<void>>{};
  List<Json>? historyPages;
  http.Response reply(Object data) => http.Response(jsonEncode(data), 200);
  Json command(String id, String target, {String? token}) => {
    'id': id,
    'runId': 'run',
    'kind': 'present',
    'status': 'pending',
    'deviceId': w.deviceId,
    'tabId': w.windowId,
    'appId': target,
    'expectedViewToken': token ?? w.active?.token,
    'expectedGeneration': 0,
    'intent': {
      'viewId': target == 'browser' ? 'browser' : 'room',
      'targetIds': ['desk'],
    },
  };
}
