# Relay

**A personal workspace where one AI agent works across the apps you build.**

“Is this desk wider than the one I have?” With a product page open in
Relay’s browser and your current desk in a room layout app, you can ask
once. The agent can compare the measurements in chat and highlight your
desk on the floor plan so you can check the answer.

You choose which apps to connect. Each app defines what the agent can do.
The longer-term goal is to let you change the apps themselves through that
same conversation.

![Relay’s start page with a list of connected apps and chat on the right](docs/images/workspace.png)

*The apps shown here belong to one workspace. Relay includes Browser, Files
and a Room layout example.*

## Why connect your apps?

When a question spans two apps, you often end up copying information into
chat and then searching both apps again to check the answer. In Relay, the
agent can cite a record and open it right where the answer came from. You
can use the app’s own controls to explore further.

You can add an app without changing Relay. Each app keeps its own
data, interface and choice of technology. You can still use it on its own.

## What you can do today

- Ask about a report and have the agent open the relevant section. Switch
  to another app to compare its results without starting a new conversation.
- In the Mac app, put two tabs side by side. Ask about selected text in a
  PDF, a YouTube transcript or notes in a folder you share. The agent has
  read-only access to shared folders.
- Reopen your tabs, split views and chat after a restart. With
  [search by meaning](docs/running.md#tab-search-by-meaning) set up, typing
  “apple” can find a Japanese web page about りんご.

## How it works

An app joins by address through a [small HTTP protocol](docs/integration.md).
Relay reads the app’s name and description when you connect it. When the
agent needs the app, it asks for the list of operations it can call.

In the included Room layout app, for example, the agent can ask what’s in
the work area. The app returns the dimensions of the desk and lamp along
with instructions for showing them. The agent can then ask the app to
highlight both objects on its own floor plan.

## Try the scripted demo

Relay is a prototype in daily use. The main client runs on macOS 14 or
later. You can try chat and connected apps in a web browser, including on
Windows. The Windows desktop client is in testing and Android is in early
testing.

Use Node.js 24.x (24.9 or newer) and Bash (WSL on Windows). Follow the [setup steps](docs/development.md#run-the-backend)
through `npm run build`. From the repository root, start the example app
in one terminal.

```sh
node examples/room-layout/server.ts
```

In a second terminal at the repository root, start Relay.

```sh
RELAY_APPS_FILE=examples/room-layout/apps.json npm start
```

Open [Relay](http://127.0.0.1:3250), choose **Open your apps → Room layout**
and send “Show me the furniture.” The script highlights all four items
on the plan regardless of what you ask. It needs no API key.

For open-ended questions, [connect Claude, OpenAI or DeepSeek](docs/running.md#use-a-real-model).
Relay stores conversations and memory on your computer. Your model provider
receives the content the agent uses to answer. Relay has **no login**.
If you [enable access over Tailscale](docs/running.md#open-it-from-another-device),
any device on that private network can use your workspace.

## Where Relay is heading

Imagine asking for a new tool to compare furniture layouts, trying it in a
tab and asking for changes as you work. The goal is to let you create apps,
fix bugs and customize Relay itself this way. Relay can already start and
stop registered app servers. Running new code in isolation and letting you
review each change before it goes live are still ahead.

## Documentation

- [Using the Flutter client](flutter/README.md) covers tabs, browsing and shared files.
- [Running Relay](docs/running.md) covers setup, backups and app servers.
- [Connecting an app](docs/integration.md) walks through the protocol.
- [Architecture](docs/architecture.md) and [development](docs/development.md) explain how Relay is built.
