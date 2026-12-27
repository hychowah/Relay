# Slice 8: test cases and comparisons on the screen

The working design of this slice. It goes when the slice closes; what lasts
moves to `docs/development.md`, `docs/architecture.md` and `flutter/README.md`.

## Rules

- **Test cases** is one place in the menu, with three parts: to review,
  confirmed, comparisons. Desktop only for now.
- A screen shows of a case only what Relay's case and comparison routes give,
  which read through `Usable`. It never fills a gap from another route. What is
  forgotten, in Trash, moved or gone is named as that, without its text.
- A change made elsewhere is told. It never overwrites what the user is
  editing, and their edit never overwrites it.
- No text of a case enters a bug recording, a log or a file.
- No button starts a comparison. The screen gives the command to copy.
- Before **Allow** the user sees the provider, the number of cases and the
  dollar limit. One click allows once.

## Reads

| Route | Gives |
| --- | --- |
| `GET /api/cases` | For each case also who reported it, how and when, and whether it is confirmed but held back |
| `GET /api/cases/:id` | Also the text of each message that its checks name, and the words of each search |
| `GET /api/cases/:id/messages?q=` | Messages of the user to choose the deciding one from: at most 20, and only those that can be set |
| `GET /api/comparisons` | Every comparison with its totals, the newest first |
| `GET /api/attempts/:id/found` | For each check whose result holds: what was asked, expected and forbidden, and what that side found and was given |

## Exits

1. A widget test for each action, against an invented Relay.
2. A comparison has the same numbers here as in `memory-eval --open`.
3. What can no longer be shown says why and shows no text, also when that
   happens while the screen is open.
4. Each part says, while it is empty, how it gets filled.
5. Every flow works by keyboard, in both themes, with long texts, at 720 × 600,
   the smallest window on the Mac.
