# Private comparisons (slice 6)

Working document for this slice. It goes when the slice is done, and what
lasts moves to the standing documents.

One command takes two versions of memory, gives each the state that memory was
in when an answer went wrong, repeats what that question looked up, and scores
what each found. No model runs. It answers one question: could Relay have found
better evidence in what it had?

## Scoring

`server/evaluation/score.ts` is pure. For one check and what a side did, it
gives six parts, each by itself: write, scope, ready in time, retrieved, in
context, answer. Each is right, wrong, to review, not ready or not tested.
`rubric.ts` says which parts decide for each kind of trial, and which words put
a value in doubt. A number is a whole quantity with its unit. An answer passes
by itself only when it has no other quantity of that unit, or when the clause
with the value names the case asked about, and nothing in the clause puts it in
doubt. The rest goes to a person, whose verdict stays.

## Records

| Table | Holds |
| --- | --- |
| `case_comparisons` | One comparison: its sides, by the ids of what they are made of, and how many cases it left out and why |
| `case_attempts` | One side on one case: the revisions used, the ids of all values and messages it was given, and what it found |
| `case_judgements` | One scoring of an attempt: the revision of the checks, the scorer, the rubric, who judged, and the verdicts. Only added |

An attempt holds ids. It holds text only of a value that Relay does not know,
from a memory that makes its own. A Forget removes each attempt that was given
the value or says it, and ends all that still run. A deleted chat removes each
attempt that used a message of it. An attempt with text of its own can say
anything that it was given, so there each value, page, search and quoted
message counts as used. An older release does none of this, so the next start
catches up.

## Routes

| Route | Does |
| --- | --- |
| `POST /api/comparisons` | Makes one of the confirmed cases, and gives the working folder and the ids of the attempts |
| `POST /api/attempts/:id/start` | Hands out the inputs of one attempt |
| `PUT /api/attempts/:id` | Takes its result. Refused with 409 when any of its inputs is not what it was |
| `POST /api/attempts/:id/verdicts` | A person's verdict on what the scorer cannot tell |
| `POST /api/comparisons/:id/end` | Ends it and removes the working folder |
| `POST /api/comparisons/:id/score` | Scores the kept results again |
| `GET /api/comparisons/:id` | The comparison, as Relay and the command show it |
| `GET /api/releases/:id/files` | The source of a kept release |

## Privacy

- A side runs in a process of its own without any network, in a file system
  that holds only its own files, read-only, and the folder that Relay hands out
  inside its data folder. Its database is in memory. This needs `unshare` and
  `bwrap` on Linux.
- Nothing that a side prints is shown. The command prints ids, counts, times
  and fixed sentences.
- Relay empties the folder on a Forget and when a chat or case is deleted for
  good, and removes it at the end and at start.

## Done when

- On the housing example the exception was not there yet, and chat search
  stands on its own line.
- Two rankings give different results, and the comparison names ranking. When
  more than one thing differs it says that it cannot tell.
- The same attempts are scored again after a change to the rubric or a check,
  and both judgements stay.
- A side that cannot run is unavailable before any case is asked for.
- Nothing from after the cutoff and nothing of the other side is reached.
- A planted marker is in no file of the checkout and no output, also when the
  run fails, is stopped or is killed.
- A Forget, a deleted chat, Trash and a moved question end the attempt.
- Trips to the release before this one and back leave nothing forgotten.
