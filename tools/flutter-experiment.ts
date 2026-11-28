// Backend for the Flutter app. The service sets RELAY_DATA_DIR; the default is this checkout's test data.
import {flutterReleases} from '../server/flutter-releases.ts';
import {serve} from '@hono/node-server';
import {serveStatic} from '@hono/node-server/serve-static';
import {mkdirSync, existsSync, copyFileSync, chmodSync} from 'node:fs';
import {appRegistry} from '../server/app-registry.ts';
import {startWorkspace} from '../server/runtime.ts';
import {createBrowser} from '../server/browser.ts';
import {createFiles} from '../server/files.ts';
import {attachBrowserProxy} from '../server/browser-proxy.ts';
import {ProviderSettingsStore} from '../server/provider-settings.ts';
import {addAppServers} from '../server/app-servers.ts';
import {addAdBlock} from '../server/ad-block.ts';
import {onlyRelayHosts, relayHosts} from '../server/relay-hosts.ts';

const relayOrigin = process.env.FLUTTER_RELAY_ORIGIN || 'http://127.0.0.1:3250';
const browser = createBrowser();
const dataDir = process.env.RELAY_DATA_DIR || 'runtime/flutter';
mkdirSync(dataDir, {recursive:true});
const files = createFiles(dataDir);
const apps = appRegistry(process.env.RELAY_APPS_FILE, [browser.app, files.app]);
// Import service settings once; subsequent changes belong to this experiment.
if (process.env.RELAY_PROVIDER_DIR && !existsSync(`${dataDir}/provider.json`)) {
  const source = `${process.env.RELAY_PROVIDER_DIR}/provider.json`;
  if (existsSync(source)) {
    copyFileSync(source, `${dataDir}/provider.json`);
    chmodSync(`${dataDir}/provider.json`, 0o600);
  }
  const settings = new ProviderSettingsStore(dataDir);
  settings.save(settings.prepare({mode:'deepseek', model:settings.status('deepseek').model}));
}
const workspace = await startWorkspace(dataDir, apps);
workspace.app.route('/', flutterReleases(`${dataDir}/releases`));
files.addRoutes(workspace.app);
addAppServers(workspace.app, process.env.RELAY_SERVERS_FILE);
// The Browser's ad blocking rules (desktop only). Hourly, so a first start
// without the network gets the lists soon after it is back.
const refreshAdBlock = addAdBlock(workspace.app, `${dataDir}/ad-block`);
void refreshAdBlock();
const adBlockTimer = setInterval(() => void refreshAdBlock(), 60 * 60_000);
adBlockTimer.unref();
workspace.app.use('/flutter-host.html', async (c, next) => {c.header('Cache-Control', 'no-store'); await next();});
workspace.app.use('/*', serveStatic({root:'./public'}));
const server = serve({fetch:onlyRelayHosts(workspace.app.fetch, relayHosts(3250, relayOrigin)), hostname:'127.0.0.1', port:3250});
browser.attach(server);
const proxy = attachBrowserProxy(server);
console.log(`Flutter experiment: ${relayOrigin}`);
async function close() {clearInterval(adBlockTimer);server.close();browser.close();proxy.close();await workspace.close();}
process.once('SIGTERM',()=>void close());
process.once('SIGINT',()=>void close());
