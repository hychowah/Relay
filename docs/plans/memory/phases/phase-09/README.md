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

- Relay could compare versions of memory on private test cases. It could not
  test the evidence of an app.
- The app's keyword search is the baseline and stays as it is.
- How Relay's agent behaves when nobody names the app has only been read in its
  prompt. No run has recorded it.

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
| An edit after confirming undoes only that confirmation; one after the freeze changes nothing that later steps read | `tests/study.test.ts` |
| A folder in a checkout, or open to other accounts, is refused | `tests/study.test.ts` |
| Capture keeps misses, whole passages within the budget and pictures, keeps nothing when the app changes midway, and marks a missing revision unavailable | `tests/study.test.ts`, on an invented app |
| The command's output holds nothing private, also when a step fails | `tests/memory-eval/study.test.ts`, with a planted word |
| The documented example runs up to the capture | `tests/memory-eval/study.test.ts`, and once by hand in a browser |
| Nothing of the app under test stands in Relay's code | A search of the changed code; the tests use an invented app |
| 30 questions and seven chat checks, confirmed and frozen, with the fingerprint here | Open |
| A report on all 90 planned answers, with each missing one shown | Open: slice 2 and the real run |
| Chat results apart from that, with the original behaviour recorded first | Open: slice 3 and the real run |
| A recommendation: when to consult the app, what to fix first, whether more search work is justified | Open |

## Limits

- No question is drafted or confirmed, and no real model was run. The real app
  was only probed for the length of its answers; the command has not run on it.
- The app reports no version of its text extraction or its index. The capture
  says so, and holds the app's answers themselves.
- B is one search with the question's own words, without a second try.
- Thirty questions show clear failures, not small differences.
- The user confirms by a button on a local page. A program under the same
  account could press it too.

## Next

For the main agent, beside slice 2:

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
6. Slices 2 and 3. Before any paid run, the user allows it with a limit, after
   being told what goes to whom. The chat baseline runs before the 90 answers.
7. The user grades. Then write the recommendation, with nothing private in it.
