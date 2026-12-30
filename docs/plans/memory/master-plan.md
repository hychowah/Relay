# Memory subsystem and private tests
Status: active

## Goal

One flag on a wrong answer becomes a private test by itself, holding what
Relay knew when it answered. Months later the user can try another way of
finding memories, or another memory manager, against that test and see which
would have prevented the mistake in time. A manager on trial fits in without a
change to Relay.

## Core ideas

These stay; implementation details may change.

- One repository and one process. Memory is a subsystem behind a small,
  explicit interface, and the structure check keeps it so.
- Three things keep versions of their own: what Relay remembers, the software
  that remembers, and the records that judge it.
- Any past state of memory can be rebuilt. Each model step names the state and
  the release it worked with. What was not recorded says so and is never
  guessed.
- A test points to the original records instead of copying them, so a Forget
  or a deleted chat reaches it.
- Private tests stay out of Git, logs and command output. Nothing goes to a
  model provider until the user allows that comparison, with a dollar limit.
- Only a person confirms what a test expects.

## Who owns what

| Thing | Owner | Reason |
| --- | --- | --- |
| Values, their history, Forget | Memory | It is what memory is |
| Projects, pages, suggestions, a question's project | Memory | A correction or a Forget changes them together with the values |
| Reading rules, prompts, tool texts, what each step was given | Memory | A trial manager changes these |
| Memory and project routes | Memory | They are the user's half of it; outside, the interface would grow by some 15 methods |
| Chats, messages, runs, tool records, bots, chat search | Relay | They exist without memory |
| Which release and which model step ran | Relay | They describe all of Relay |
| Flags, tests, comparisons, scoring | Evaluation, beside memory | They must outlive every manager they judge |
| Running a comparison | `tools/memory-eval/` | It drives memory through the same interface as Relay |

Evaluation lives in `server/evaluation/`.
[The architecture](../../architecture.md#boundaries) holds the rules, and the
[development guide](../../development.md#compare-on-your-own-test-cases) how a
private comparison runs.

## Slices

In order; 7 and 8 can run side by side. Each leaves `main` releasable.

| Slice | Delivers | Done when |
| --- | --- | --- |
| 1. Boundary | `server/memory/` behind its interface, with `Store` as its host | Tests, tool texts, workspace text and stored data are unchanged; each new rule fails on a planted violation |
| 2. History | Numbered changes, any past state, **Forget for good** on an undone save, owner-only files | A state loads back as it was saved; a correction is one change or none; a forgotten text is gone from the file's bytes |
| 3. Decision record | What each step read, which release ran, the source of each release | Two steps are two records; a save names its release; a kept build equals the running files |
| 4. Private candidate | A flag prepares one test case, through restarts | Repeated flags make one case with the first cutoff; a Forget reaches notes and cases; an unsafe folder turns cases off |
| 5. Replaceable stages | One file per stage, and the smallest interface a manager must have | Prompts are unchanged; editing a stage changes only its ID; an invented manager answers a question |
| 6. Comparisons | Six-part scoring, retrieval replay, `memory-eval --private` | 118 mm never counts as 18 mm; two rankings can score differently; no private text reaches the checkout or the output |
| 7. Manager replay | The original messages again at their original pace, with recorded or, once allowed, real models | One manager misses a deadline that another meets; nothing is sent without permission; the whole acceptance test passes |
| 8. Screens | **Test cases** in Relay: review, confirmed cases, comparisons | The screen and the command show the same numbers; the user has checked it on the Mac |

## Decided by the user on 2026-12-27

- Every part is built, also what is not needed yet.
- Relay moves toward a modular monolith.
- Undo keeps the value privately, for tests only, with **Forget for good**
  beside it.
- An undone value goes with its chat, unless a test uses it, and so does one
  that **Wrong project** took out without a new place.
- All chats are kept, so that every value can be traced to its source. They
  take little room, and automatic clean-up of chats is off in live Relay: a
  chat goes only when the user deletes it. What other chats looked up in it
  stays with them.
- Should someone switch it on, automatic clean-up keeps a chat that a test
  uses. The user can still delete the chat by hand, which removes the test.
- Memories stand on their own: forgetting one leaves the sentence that another
  keeps as its source, also where it names both. Once the chat is deleted, that
  sentence is the only trace of where the other came from.
- Database copies made before a deployment stay until the user says otherwise,
  and Forget does not reach them.

## Next

1. A real search by meaning: `Search.find` answers at once, and a side has no
   network. It needs a `find` that can wait, up through `memory_search` and the
   replay, and the index of a past state made inside the side, with a model
   that lies among its own files. A model that lies elsewhere needs a way out
   of the side: the place for it is the message channel to the command.
2. Slice 8: the user checks the screens on the Mac. Then its [working
   design](phases/phase-08/working/screens.md) goes.
3. After that, a first `manager` comparison with a real provider. The user
   allows it on its screen, with a spending limit. See first whether a model
   that thinks at length finishes within the limit for one answer.
4. One database shape: rebuild the four tables of older databases without the
   key to `projects` (`conversations`, `messages`, `memories`,
   `project_pages`), with a database copy first, before another manager goes
   live.
5. Later: the server checks a stamp over what a decision on a test case rests
   on, as it does for the permission of a comparison, in place of the client's
   read before it sends. Until then a decision made elsewhere in the moment
   between is not seen.
6. After [Phase 2A](phases/phase-09/README.md), if the user wants it: test in
   ordinary chats whether the agent finds an answer that only a book in another
   language holds; fix the empty deepseek-flash answers and the picture of a
   wrong figure.
7. Before the rule for sources that conflict (`agentPrompt`) goes live: a
   real-model run on made-up cases, within a spending limit from the user. Do
   models say it and search the web?
