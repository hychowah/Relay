# Relay

**A self-hosted AI workspace for your browser, files and the apps you build.**

Select a passage in a paper and ask the agent to compare it with your
notes. It can show you where the two sources disagree. Chat stays
beside your tabs, so you can check the answer in the original app and
ask a follow-up about whatever you select next.

If the app itself needs a change, you can turn that discussion into a
coding request with [Relay Coding](#build-with-relay-coding).

![Relay comparing two desks in chat beside a floor plan with the current desk and lamp highlighted](docs/images/workspace.png)

*An example conversation using sample data. The standing desk comes from a
browser tab. The floor plan comes from Room layout, the example app included
with Relay.*

## Work alongside your agent

Suppose you're choosing a motor. On the Mac, select a torque rating in
the supplier's PDF. Then ask about it in chat.

> The datasheet says 12 N·m. My notes say 4 N·m. Is one the peak rating
> and the other the continuous rating? Show me the wording in both.

With page context on, Relay includes the selection with your question.
The agent can search the folders you've shared. Open the file it finds
beside the datasheet to check what each rating measures.

You can also highlight passages to revisit later or put a lecture beside
the paper and ask about the YouTube transcript as it follows the video.
If you lose track of a tab, search by title, address or page text. With
[search by meaning](docs/running.md#tab-search-by-meaning) configured on
the host's NVIDIA GPU, a search for “apple” can find a Japanese page
about りんご.

## A workspace that remembers

Reopen Relay and pick up your tabs, split views and unfinished message.
Devices connected to the same server share conversations, while each
keeps its own tabs and layout.

You can use Claude, OpenAI or DeepSeek and create bots for different
tasks. You choose which apps each bot can use. A research bot, for
example, might have access only to Browser and Files.

When the agent remembers a preference, you can see what it saved and
undo it. You can also review, edit or delete memories later.

## Extend your workspace

Browser and Files are built in. You can connect an app you already use
through a [small HTTP protocol](docs/integration.md). The app keeps its
own interface, data and choice of technology. It tells Relay what you're
looking at and which operations the agent can use.

In Room layout, for example, the agent can ask what's in the work area.
The app returns the measurements and tells Relay which objects to highlight.
Click the lamp yourself and ask “How wide is this one?” The app sends your
selection with the question. If you change views while the agent is working,
your choice takes precedence.

## Build with Relay Coding

[Relay Coding](https://github.com/hychowah/relay-coding) is a separate app
you can connect to Relay. Suppose your motor catalogue has just one field
for torque. Once you've connected the catalogue's repository to Relay
Coding, you can ask for a change in the same chat.

> Draft a request for Codex to split torque into peak and continuous
> ratings. Flag entries for review when the source doesn't say which
> rating it gives.

Review the request, edit it and press **Start** when you're ready. The
session opens in a tab where you can answer questions, approve actions
and inspect changes. Relay Coding supports Claude Code, Codex and
Antigravity.

![Relay Coding showing a sample coding session that adds pinned notes to a notes app](https://raw.githubusercontent.com/hychowah/relay-coding/61d567a5b6e2d5103d38b453e9a1ee99f21c25e6/docs/images/desktop.png)

## Privacy and current limits

Relay stores conversations and memory on the computer running the
Relay server. Your model provider receives the content the agent uses to
answer, including text it reads from shared folders. The Files app can
read those folders but cannot change them.

**Relay has no login.** By default, only the host computer can reach it.
If you [enable access over Tailscale](docs/running.md#open-it-from-another-device),
any device on that private network can use your workspace.

Relay is a prototype in daily use. The main client runs on macOS 14 or
later. The Windows desktop client is in testing and Android is in early
testing. A web client supports chat and connected apps.

## Where Relay is heading

Imagine asking for a comparison view in your catalogue, trying it in a
tab and refining it with the datasheet and your notes still open.
The goal is to let you build apps and customize Relay itself this way.
Running new code in isolation and reviewing each change before it goes
live are still ahead.

## Documentation

- [Using the desktop and mobile apps](flutter/README.md)
- [Running Relay](docs/running.md)
- [Connecting an app](docs/integration.md)
- [Architecture](docs/architecture.md) and [development](docs/development.md)
