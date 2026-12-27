# Replaceable stages (slice 5)

Working document: it goes when the slice closes, and what lasts moves to
[the architecture](../../../../../architecture.md).

## Aim

Someone tries another way of finding memories, or another whole manager,
against a private test. Exactly one component then changes: one file in
`server/memory/stages/`, or the folder `server/memory/`. Behaviour does not
change in this slice, and no table, column or route does.

## Parts

1. The guidance on memory in the workspace text comes from `context`. The host
   puts it where it stood. The model reads the same bytes.
2. One file per stage. Decisions go in, reading and writing the database stays
   outside: a stage is plain functions on plain data.
3. `MemoryManager`, what a manager on trial must provide, and `Memory`, what
   Relay needs besides.

| Stage | What it decides |
| --- | --- |
| `routing.ts` | Which project a question starts in, and the guidance for `project_use` |
| `extraction.ts` | The reading rules, the save guidance, the check's prompt, how its answer is read |
| `schedule.ts` | When the check is skipped, and how long it may take |
| `updates.ts` | Which value stands |
| `search.ts` | Which values match a query |
| `ranking.ts` | Their order |
| `context.ts` | The order and fit of what a step is given |
| consolidation | None today, and `describe()` says so |

`contracts.ts` holds the types and one version number per stage. A stage's ID
is the hash of its file.

## Rules

- A stage imports only `contracts.ts`, `server/word-search.ts` and `shared/`.
- No registry, no option and no loading by name.

## Exits

- Existing tests pass with their expectations unchanged.
- Workspace text, tool descriptions and the check's prompt are equal byte for
  byte on both versions, on the same invented states, and so is what is given,
  left out, found and saved.
- A changed stage file changes that stage's ID and nothing else in `describe`.
  A kept build gives the same IDs as the running service.
- An invented manager with only the methods of `MemoryManager` answers a
  scripted question through Relay's own calls.
- The rule on a stage's imports fails on a planted violation.
- A step, a search and the start are not slower.
