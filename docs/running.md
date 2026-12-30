# Running Relay

How to configure a running Relay: model connections, other devices, backups
and the app servers screen. To build, test or publish Relay, see the
[development guide](development.md).

## Use a real model

### Connect directly with an API key

For a fresh clone, stop the demo backend and run this in Bash from the
repository root. Use `openai`, `anthropic` (Claude) or `deepseek` for
`provider`. The prompt hides what you type. Keep the key out of chat.

```sh
provider=openai
(
  set -e
  umask 077
  folder="${RELAY_DATA_DIR:-runtime}/provider-keys"
  mkdir -p "$folder"
  read -rsp "API key for $provider: " key
  echo
  printf '%s\n' "$key" > "$folder/$provider"
)
RELAY_PROVIDER_ACCESS=direct RELAY_APPS_FILE=examples/room-layout/apps.json npm start
```

Open **Model connection**, select your provider, choose a chat model from
your account and click **Save connection**. A configured key means Relay
can read the file. Listing models and sending a message contact the provider.
Provider charges may apply.

The example uses the default `runtime/` data folder and the Room demo.
If you changed `RELAY_DATA_DIR` in `.env`, export that same path in Bash
before saving the key. Omit `RELAY_APPS_FILE` to run without Room.
Set `RELAY_PROVIDER_ACCESS=direct` in `.env` to keep using direct access
after a restart.

Direct access applies to all live providers. Relay reads each key from its
file on every use and sends requests over HTTPS without checking NordVPN.
Replacing or deleting the file takes effect on the next request. The agent
receives only a temporary local token. Browser and web search keep their
own VPN check.

### Use key-gate (default)

With `RELAY_PROVIDER_ACCESS=key-gate` or the setting omitted, Relay ignores
direct keys, even if key-gate is unavailable. This separate service on the same
computer keeps your keys and sends Relay's model requests only while NordVPN is
connected. Install key-gate as its README says, store each provider's key in
it, and give Relay one key-gate pass per provider in its data folder. With
`RELAY_DATA_DIR` set in your shell to Relay's data folder, for DeepSeek:

```sh
sudo key-gate set-key deepseek
umask 077; mkdir -p "$RELAY_DATA_DIR/key-gate"
sudo key-gate add relay-deepseek deepseek > "$RELAY_DATA_DIR/key-gate/deepseek"
```

Do the same for `anthropic` and `openai`. Relay reads a pass each time it
uses it, so a new pass works without a restart. Then open **Model connection**
in the page: under the chosen provider it says whether key-gate holds that
provider's key, or why it cannot tell.
`RELAY_VPN_CHECK=off` turns off only Relay's own NordVPN check, which covers
the agent's web searches and the Browser; key-gate checks NordVPN for every
model request.

## Web search

The agent checks facts on the web through the Browser app, so a bot without
the Browser among its apps cannot search. Searches and page reads go to
[Parallel](https://parallel.ai)'s hosted server, which fetches the pages
itself. Parallel sees each search's goal and queries, and each page address
with the question asked of it; Relay sends it nothing else from the chat and
refuses private addresses and links that carry a signature or access token.
Relay checks NordVPN before every request.

`RELAY_WEB_SEARCH` chooses how, read when the service starts:

- `free`, the default, needs no key or account and has a lower limit. It
  never uses your account.
- `auto` is free until the free limit is reached, then uses your Parallel
  account, billed, until that limit ends. It needs the key below.
- `account` bills your Parallel account for every search and page read
  ([prices](https://docs.parallel.ai/getting-started/pricing)) and has higher
  limits. The key stays where `RELAY_PROVIDER_ACCESS` keeps the model
  providers' keys. With key-gate (a version that knows the `parallel`
  service):

  ```sh
  sudo key-gate set-key parallel
  umask 077; mkdir -p "$RELAY_DATA_DIR/key-gate"
  sudo key-gate add relay-parallel parallel > "$RELAY_DATA_DIR/key-gate/parallel"
  ```

  With `direct`, save the key in `$RELAY_DATA_DIR/provider-keys/parallel`, as
  [above](#connect-directly-with-an-api-key) with `provider=parallel`.

A missing or refused key stops the searches that need it, with a message that
says so; they are not sent for free instead. When a limit of Parallel's is
reached and no account takes over, Relay sends no more requests of that kind
until the time Parallel gave, or for a minute when it gave none, and the
agent answers from what it has or says what it could not check. A restart
forgets the wait.

## Tab search by meaning

The Flutter app's tab search matches words on the device. To also match by
meaning, in any of English, Japanese and Chinese, the service runs a
local embedding model on the host's NVIDIA GPU (CUDA). Page text and queries
never leave the host, and the vectors stay in the backend's memory. Without
the model the search matches words only, and its list says why.

1. Make a Python 3.14 virtual environment outside the repository and install
   the pinned engine dependencies (about 6 GB with CUDA):

   ```sh
   python3 -m venv ~/.local/share/relay-embedder/venv
   ~/.local/share/relay-embedder/venv/bin/pip install -r embedder/requirements.txt
   ```

2. Download the model's pinned weights once, 1.2 GB (the backend never
   downloads anything):

   ```sh
   ~/.local/share/relay-embedder/venv/bin/python -I embedder/engine.py --download \
     --model Qwen/Qwen3-Embedding-0.6B \
     --revision 97b0c614be4d77ee51c0cef4e5f07c00f9eb65b3 --query-prompt query
   ```

3. Start the service with `RELAY_TAB_SEARCH_PYTHON` set to that
   environment's `python`. It loads the model in about 8 seconds and keeps
   1.5 GB of GPU memory and about 1.3 GB of RAM while it runs.

**Search tabs by meaning**, under Tabs in the app's workspace menu, turns
meaning search off for every device: the engine stops and frees its memory,
and the tab search matches words only. Turning it on loads the model again.
The choice is kept in the data directory's `tab-search.json`; it is on until
turned off. `PUT /api/tab-search/meaning {on}` does the same.

`GET /api/tab-search/status` on the backend reports the model, its revision,
the device, the state (`absent` when not set up, `off`, `starting`, `ready` or
`failed`), its memory, the last query's time, the last error, and how many
pages are indexed. When the engine fails, Relay starts it again after 5
seconds, then waits twice as long after each failure in a row, up to 5
minutes.

`RELAY_TAB_SEARCH_MODEL=harrier-oss-v1-270m` selects a smaller model (0.8 GB
of GPU memory) that finds fewer pages in another language; download it as in
step 2 with `--model microsoft/harrier-oss-v1-270m --revision
31de22b673913c7d658c0f03f792d77c2dcf8ebd --query-prompt web_search_query`.
Other models need a row in `server/tab-search-engine.ts` and an
[evaluation](development.md#tab-search-evaluation); with an unknown name the
backend does not start.

## Connect your own app

Implement the [protocol](integration.md) in the app, copy `apps.example.json`,
set the app's address, and start Relay with `RELAY_APPS_FILE` pointing at your
copy. Later edits to that file apply without a restart; reload the page to see
them.

## Open it from another device

Relay is one service for the Flutter app and the web page. By default it
listens only on the computer's own loopback address, on port 3250. Other
devices reach it over a private [Tailscale](https://tailscale.com) network (a tailnet).
Nothing is opened to the internet. Relay has no login of its own, so every
device on the tailnet can use it.

The Flutter app's Browser reaches the backend on that same port. Older apps
used a second port, 3251, which the backend no longer opens: Stable builds
before 0.0.17, and Windows builds made before commit `acad2d8`, cannot read
pages or transcripts. Install a newer build.

1. Install Tailscale on the host computer and on each device, all in the same
   tailnet.
2. On the host, forward one tailnet port to the service's loopback port:

   ```sh
   tailscale serve --bg --tcp=<tailnet port> tcp://127.0.0.1:<service port>
   ```

   `tailscale serve status` lists the forwards. `tailscale serve --tcp=<tailnet
   port> off` removes one.
3. Start the service with `RELAY_ORIGIN` set to the address devices will
   open, `http://<host>:<tailnet port>`. Built apps get the same address at
   build time; see the [development guide](development.md#run-the-backend).
4. From another device, open that address: in a browser it shows the web
   page. Do this after every restart of the service, not only on the host.

The service's port also lets the Browser's local tabs on the Mac and Android open
pages the host serves on its own localhost, any port, so every tailnet device
can reach those pages too.

The service answers only requests whose Host is `127.0.0.1` or `localhost` on its
port, or the host and port of the origin you set. Any other Host gets 403, so a website that points its
own name at Relay (DNS rebinding) is refused.

### Windows with WSL

With the services in WSL 2 and Tailscale on Windows, a connection runs from the
device through the tailnet to Windows' `127.0.0.1`, then through WSL's
localhost forwarding (`wslrelay.exe`) to the service. Before WSL 3.0.4 that last
hop has a bug: if a service restarts while a relayed connection is stuck,
Windows keeps a dead listener on the port. Devices then connect and hang,
although the service answers inside WSL. WSL 3.0.4 and later fix it
(microsoft/WSL pull request 41948); no 2.7 release has the fix. Two `LISTENING` rows for the port in
`netstat -ano -p TCP` on Windows show it. Restart WSL to recover.

## Keep your data

Records are stored in `RELAY_DATA_DIR` (default `runtime/`). To back up, stop
Relay and copy that whole folder; restore it to the same path. The folder also
may contain API keys in `provider-keys/` and passes in `key-gate/`. Keep backups private.

At each start Relay closes the folder and its database to other accounts on the
computer (modes `0700` and `0600`), so a program that reads them must run as
the same user. Where the drive or the folder's owner does not allow that, Relay
warns once and runs with the access rights as they are. Forgetting a memory
clears it from the database file, which pauses Relay for about a second per 150
MB. It does not reach your backups, and the original message stays in its chat.
If a sentence of yours named two things, the memory of the other still has it,
also for the agent, until you forget that one too.
An undone memory stays privately in the database until you choose **Forget for
good** or its chat is deleted, by you or by auto-clean. Both clear it from the
file in the same way. A memory whose chat is already deleted, or that you wrote
or edited yourself, is cleared as soon as it is undone. While a test case uses
an undone memory, it stays longer, until no case does. After a deleted chat or
such an Undo, its words can still stand in an old version of a project's page
or in a suggestion for one, which only a forget clears. What the agent found or
read of a deleted chat from another chat also stays, with that other chat.

To go back to a release without the memory history (`server/memory/history.ts`),
restore a copy of the database from before the upgrade, or stop Relay and empty
the tables `memory_changes` and `ended_memories` first. That release does not
know them: what the user forgets there would stay in `ended_memories`, and no
past state would say that something is missing. Emptying them deletes the
private copies of undone memories. The next start of a release with the history
clears the file of deleted text and starts the history anew.

A release from before the decision record (`server/memory/reads.ts`) opens the
database too, but finds nothing of what this one gave the model, and Marked wrong
shows those answers without it. The next start of a release with the record shows
it again, with what the older one recorded in between.

A release from before `server/evaluation/` shows only the answers that are
marked wrong while it runs. The earlier marks stay in the database, but they
cannot be seen or taken back there. The next start of a release with that folder
shows both, and removes the marks of chats deleted in between. The older one does
not know the test cases either: what you forget there stays in them and in the
notes on your marks. If you may forget something there, first clear **Test
cases** in **Stored data** and take back the marks whose notes say it.

Each answer marked wrong becomes a private test case in the same database,
unless the data folder lies in a Git checkout or is open to other accounts.
Forgetting a memory also takes it out of these cases and of the notes on your
marks.

## Manage app servers

The Flutter app can start and stop the servers of your local apps. Choose
**App servers** in the workspace menu: each server shows whether it is
running, starting, stopping, stopped or failed, with Start, Stop, Restart, a
**Start with the computer** switch and its recent log lines. An app tab that
cannot load has an **App servers** button that opens the same screen.

Relay is only a remote control. Your user service manager (`systemd --user`)
runs each server from its own user unit, so servers keep running when Relay
restarts, restart after a crash, and keep their logs. Relay never writes or
changes a unit; start commands live only in the unit files on the host.

Each server needs its own user unit, set up once, for example
`~/.config/systemd/user/notes-web.service` with made-up values:

```ini
[Unit]
Description=Notes web

[Service]
WorkingDirectory=/srv/notes
ExecStart=/usr/bin/node server.js
Restart=on-failure

[Install]
WantedBy=default.target
```

Run `systemctl --user daemon-reload`, then add one line for it to a private
servers file outside the repository, and set `RELAY_SERVERS_FILE` on the
service to that file's path:

```json
[
  {"id": "notes-web", "name": "Notes", "unit": "notes-web.service"}
]
```

`id` uses lowercase letters, digits, `-` and `_`; `name` is shown on the
screen; `unit` is the user unit Relay controls. A request names only a server
id, so the screen can act only on units the file lists. Do not list Relay's
own unit: Stop would end the backend mid-request, and
the client could not start it again. A unit without an `[Install]` section
cannot start with the computer, and its switch shows as not available.

The file is read on every request, so edits apply at once. Without
`RELAY_SERVERS_FILE` or the file, the screen is empty; a file that cannot be
read or is not valid shows its reason on the screen.
