# Phase 2A

Status: active

Does giving a model what a connected app finds in the user's textbooks improve
its technical answers? Does Relay's one agent consult that app when nobody names
it?

Part of the [memory plan](../../master-plan.md). The
[development guide](../../../../development.md#test-whether-an-apps-evidence-helps)
explains the command.

## Scope

| Slice | Delivers |
| --- | --- |
| 1. The frozen study | Questions and chat checks that a person confirms on a page and freezes, and the app's evidence, captured once |
| 2. Paired answers | Each question answered by the same model without evidence (A), with what the app found (B) and with verified material (C); blind grading; a corrected fact as a second version; the report |
| 3. Ordinary chats | The chat checks in a throwaway Relay, and what the agent consulted |
| 4. Consulting an unnamed app | A rule in the agent's prompt. Not built, since the baseline shows no miss |

The phase stops at the reviewed baseline. Not in it: other parsers, search by
meaning, a retrieval agent, more books, a replay of whole chats, a search of
coding sessions.

## Entry state

Relay could not test an app's evidence. The app's keyword search is the baseline
and stays as it is.

## Who verifies what

1. The main agent drafts the questions, the expected facts and C. It takes C
   from the source pages, not from what the app's search returned.
2. An independent checker compares the expected facts and C with the printed
   pages.
3. The user confirms both, beside the source pages, and has the study frozen.
4. All this comes before the capture, and before any answer.
5. An AI, a fresh agent that the main agent starts, grades all answers blind. The
   user checks those it is unsure of and 10 at random. Asked on 2026-12-30
   whether it may be so, the user said "Ok". The report says who graded.

## Exits

| Exit | Evidence |
| --- | --- |
| An edit undoes only its own confirmation, and none after the freeze counts | `tests/study.test.ts` |
| The folder is private; capture keeps misses, and nothing when the app changes midway | `tests/study.test.ts` |
| A corrected fact is a second version, and both results are shown | `tests/study-run.test.ts` |
| A, B and C differ in the sources alone, in all three wire formats | `tests/memory-eval/study.test.ts` |
| Every planned answer has a state, whatever happens to the run | `tests/memory-eval/study.test.ts` |
| Nothing leaves before the user allows that run, within a limit that holds over restarts | `tests/study-run.test.ts` |
| Grading tells neither arm nor model, and a verdict stays | `tests/study-run.test.ts` |
| An AI's grade is never a person's, and code draws the user's check list | `tests/study-grades.test.ts` |
| Nothing private is printed, also when a step fails, and the documented example runs to its report | `tests/memory-eval/study.test.ts` and `chats.test.ts` |
| Agents that consult unasked, only when named and never are told apart, a denied app is out of reach, and two versions stand side by side | `tests/memory-eval/chats.test.ts` |
| One limit holds over the many requests of a chat, and over restarts | `tests/study-chats.test.ts` |
| Nothing of the app under test stands in Relay's code | A code search |
| 30 questions and seven chat checks, confirmed and frozen | Frozen 2026-12-30: `542d1bb8dc338435835c1a35ff8c15ea08d375cbffb3ab046c75018e624ed8eb` |
| A report on all 90 planned answers, with each missing one shown | Open: the real run |
| Chat results apart from that, with the original behaviour recorded first | Runs 2 and 3 (below), not graded yet |
| A recommendation: when to consult the app, what to fix first, whether more search work is justified | Open |

## Limits

- Three expected facts changed after the checker's 14 corrections, unseen by it.
  Asked "confirm all 37 items, including the three changed ones, and freeze the
  study for you?", the user, who had read all, said "Yes". The main agent pressed
  the buttons.
- Capture: 30 found, 14 cut to 40,000 characters and two pictures.
- The chat baseline is runs 2 and 3, each allowed by the user on its page. Run 2:
  7 chats, deepseek-flash, limit $1, cost $0.08. Its first start had no
  provider pass, since `RELAY_DATA_DIR` was not set, and sent nothing; the retry used the
  same permission. Run 3: 21 chats, 7 each on deepseek-flash, gpt-6.2-sol and
  claude-sonnet-5-6, limit $12, cost $1.02. All 28 were answered. The agent
  consulted the app in all 20 that should, 16 of them without its name, and in
  none of the 8 that should not.
- No live records were used: `RELAY_DATA_DIR` gave the provider pass alone, and
  each chat had an empty data folder.
- The app reports no version of its text extraction or its index.
- B is one search in the question's words. Thirty questions show clear
  failures, no small differences.
- A program under the user's account could press Allow.
- Real providers have seen the chats, but none of the 90 paired requests yet.

## Next

1. Run the 90 answers. The user allows them on the page and types the limit.
2. Have an AI grade all runs, and give the user the page with the check list.
3. Write the recommendation, without private text.
