# Phase 2A

Status: complete

Does what a connected app finds in the user's textbooks improve a model's
technical answers? Does Relay's agent consult that app when nobody names it?

Part of the [memory plan](../../master-plan.md). The [development
guide](../../../../development.md#test-whether-an-apps-evidence-helps) explains
the command.

## Scope

| Slice | Delivers |
| --- | --- |
| 1. The frozen study | Confirmed, frozen questions and chat checks; the app's evidence, captured once |
| 2. Paired answers | Each question answered without evidence (A), with what the app found (B) and with verified material (C); blind grading; the report |
| 3. Ordinary chats | The chat checks in a throwaway Relay |
| 4. Consulting an unnamed app | A rule in the agent's prompt. Not built: the baseline shows no miss |

## Result

Good answers of 30 (right, or a wanted "cannot tell"), one model per question:

| Model (questions) | A | B | C |
| --- | --- | --- | --- |
| deepseek-flash (15) | 9 | 13 | 13 |
| gpt-6.2-sol (8) | 5 | 7 | 8 |
| claude-sonnet-5-6 (7) | 5 | 6 | 7 |
| All | 19 | 26 | 28 |

From A to B, no graded answer got worse. Empty answers count as not good: three
in A, two in B, one in C. B's other two failures: a book in another language
than the question, and a picture of another figure. For the 25 questions with
an answer in the books, the search found a marked page for 20.

Recommendation:

- Consult the app for technical questions, as the agent does; no new rule.
- Fix first: the search missed the book for both questions whose book is in
  another language; one answer failed for it. Try a second search in that
  language. Then the empty answers and the wrong picture.
- No broader search work: C is two better than B, and only one failure is a
  missed page.

## Who verifies what

1. The main agent drafted the questions, the expected facts and C from the
   source pages, not from what the app's search returned.
2. An independent checker compared them with the printed pages.
3. The user confirmed them and had the study frozen before the capture.
4. The user allowed an AI to grade ("Ok", 2026-12-30). One (claude-opus-5-6)
   graded all 112 answers blind. A second (claude-fable-5-2) judged 16, shown
   neither the first's verdicts, nor arm, model or why they were chosen. The
   user judged 2, then handed the check over: "i think you should instruct an
   subagent to do that".

## Exits

| Exit | Evidence |
| --- | --- |
| Confirming, freezing and capture keep their rules; the folder is private | `tests/study.test.ts` |
| Nothing leaves before the user allows that run, within its limit; grading is blind; a corrected fact is a second version | `tests/study-run.test.ts` |
| An AI's grade is never a person's | `tests/study-grades.test.ts` |
| A, B and C differ in the sources alone; every planned answer has a state; nothing private is printed | `tests/memory-eval/study.test.ts` |
| Whether an agent consults unasked is told apart | `tests/memory-eval/chats.test.ts` |
| One limit holds over the many requests of a chat | `tests/study-chats.test.ts` |
| 30 questions and seven chat checks, frozen | Frozen 2026-12-30: `542d1bb8dc338435835c1a35ff8c15ea08d375cbffb3ab046c75018e624ed8eb` |
| A report on all 90 planned answers, with each missing one shown | Run 5: 84 answered, 6 cut short with no text (all deepseek-flash), none failed or missing |
| Chat results apart | Runs 2 and 3 (below): 28 of 28 right |
| Nothing of the app stands in Relay's code | A code search |
| A recommendation | Result, above |
| A person grades | Not met: see who verifies what |

## Limits

- No person checked the other 110 grades. The two AIs agreed on all 10 random
  answers and on 4 of the 6 unsure ones; the other 2 are good either way. Both
  are of one company, as is one graded model, so they can share mistakes. On
  one answer in B the user said right and both AIs partly; by the AIs, B is 25.
- The second AI found the 16 answer keys right by the printed pages, but for
  one alternative that it could not check.
- Three expected facts changed unseen by the checker. The user said "Yes" to
  all 37 items; the main agent pressed the buttons.
- Capture: 30 found, 14 cut to 40,000 characters and two pictures.
- The user allowed each run on its page. Run 2: 7 chats, deepseek-flash, limit
  $1, cost $0.08. Run 3: 21 chats, 7 per model, limit $12, cost $1.02. Run 5:
  the 90 answers, limit $12, cost $0.96. Runs 1 and 4 sent nothing.
- The agent consulted the app in all 20 chats that should, 16 without its name,
  and in none of the 8 that should not. deepseek-flash got no pictures in the
  chats, but did in run 5.
- No live records were used. The app reports no version of its extraction or
  index. A program under the user's account could press Allow.
- B is one search in the question's words. Thirty questions show no small
  differences.

## Next

See the [memory plan](../../master-plan.md).
