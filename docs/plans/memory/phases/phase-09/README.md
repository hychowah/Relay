# Phase 2A

Status: active

Two questions, answered with evidence that a person can trust. Does giving a
model what a connected app finds in the user's textbooks improve its technical
answers? Does Relay's one agent consult that app when nobody names it?

It belongs to the [memory plan](../../master-plan.md). The
[development guide](../../../../development.md#test-whether-an-apps-evidence-helps)
says how the command works.

## Scope

| Slice | Delivers |
| --- | --- |
| 1. The frozen study | Questions and chat checks that a person confirms on a page and freezes, and the app's evidence, captured once |
| 2. Paired answers | Each question answered by the same model without evidence (A), with what the app found (B) and with verified material (C); blind grading; an expected fact corrected as a second version, with both results; the report |
| 3. Ordinary chats | The chat checks in a throwaway Relay, and what the agent consulted |
| 4. Consulting an unnamed app | A general rule in the agent's prompt, only if the baseline of slice 3 shows that the agent misses the app |

The phase stops at the reviewed baseline. Not in it: other parsers, search by
meaning, a retrieval agent, a replay of whole chats, more books, a search of
coding sessions.

## Entry state

Relay could compare versions of memory on private test cases, but not test the
evidence of an app. The app's keyword search is the baseline and stays as it is.
No run has recorded what Relay's agent does when nobody names the app.

## Who verifies what

These rules hold for the real study.

1. The main agent drafts the questions, the expected facts and C. It takes C
   from the source pages themselves, not from what the app's search returned.
2. An independent checker, who did not draft the question, compares its expected
   facts and C with the printed pages.
3. The user confirms both on the page, beside the source pages, and freezes.
4. All this comes before the capture that counts, and before any answer.

## Exits

| Exit | Evidence |
| --- | --- |
| An edit undoes only its own confirmation, and none after the freeze counts | `tests/study.test.ts` |
| The folder is private; capture keeps misses, and nothing when the app changes midway | `tests/study.test.ts`, on an invented app |
| A corrected fact is a second version, and both results are shown | `tests/study-run.test.ts` |
| A, B and C differ in the sources alone, in all three wire formats | `tests/memory-eval/answers.test.ts`, with made-up providers |
| Every planned answer has a state, also after a failure, a kill and a reached limit | `tests/memory-eval/answers.test.ts` |
| Nothing leaves before the user allows that run, within a limit that holds over restarts | `tests/study-run.test.ts` |
| Grading tells neither arm nor model, and a verdict stays | `tests/study-run.test.ts` |
| Nothing private is printed, also when a step fails | `tests/memory-eval/study.test.ts`, with a planted word |
| The documented example runs from review to report | `tests/memory-eval/study.test.ts` |
| Nothing of the app under test stands in Relay's code | A search of the changed code; the tests use an invented app |
| 30 questions and seven chat checks, confirmed and frozen, with the fingerprint here | Open |
| A report on all 90 planned answers, with each missing one shown | Open: the real run |
| Chat results apart from that, with the original behaviour recorded first | Open: slice 3 and the real run |
| A recommendation: when to consult the app, what to fix first, whether more search work is justified | Open |

## Limits

- No question is drafted or confirmed, and no real model was run. The real app
  was only probed for the length of its answers; the command has not run on it.
- The app reports no version of its text extraction or its index. The capture
  says so, and holds the app's answers themselves.
- B is one search with the question's own words, without a second try.
- Thirty questions show clear failures, not small differences.
- The user confirms, and allows a paid run, by a button on a local page. A
  program under the same account could press it too. Agents never do.
- No real provider has seen a study's request, with or without a picture.

## Next

For the main agent:

1. Draft 30 questions, 25 with an answer in the books and five without, among
   them a calculation, a table or figure, a wrong assumption and a chapter kept
   out of tuning. Draft seven chat checks, one of each kind.
2. Measure how long the real app's answers to them are, with a throwaway script
   in `tmp/` that prints lengths only, and set the budget once. Start from
   40,000 characters and two pictures.
3. Have the independent checker compare them with the printed pages.
4. The user confirms and freezes. Commit the fingerprint here before the first
   answer.
5. Run `capture` on the real app.
6. Slice 3. Then the chat baseline, and after it the 90 answers. The user allows
   each run on its page, which says what goes to whom, and types the limit.
7. The user grades. Then write the recommendation, with nothing private in it.
