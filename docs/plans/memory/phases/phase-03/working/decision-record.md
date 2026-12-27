# Slice 3: the decision record

For any answer, Relay can later say what memory gave each of its model steps,
in which numbered state, which release ran, and whether the provider answered.
What was not recorded says so and is never guessed.

## Tables

| Table | Side | Holds |
| --- | --- | --- |
| `memory_reads` | Memory | One row for each time memory gave values: run, step, path (`context`, `check`, `memory_search`, `project_read`), tool call, state number, time, release, project and page version, the ids returned, included and left out, characters |
| `run_steps` | Relay | One row for each model step: run, step, time, state number, what the provider answered, the message it wrote |
| `releases` | Relay | A manifest from a fixed list of fields, named by its hash |
| `builds` | Relay | The source that ran, compressed, named by its hash |

`memory_changes` gains `release_id`. A run keeps its release and thinking
effort, and a tool record its step and state number, in their JSON.
The map keeps new columns out of memory's tables, since older releases insert
by position; only `memory_changes` is free, whose every insert names its columns.
`run_memories` goes, after its rows are carried over.

## Rules

- A step is one request: OpenCode asks for the workspace state again before
  each retry and after a compaction. The plugin puts the step in a header that
  Relay's own gateway reads and takes off.
- An answer belongs to the step that wrote it: a text beside a tool call to the
  step of that call, the last message of a completed run to the run's last
  step. Any other text has no known step.
- A manifest takes nothing from the environment. The source is `server/`,
  `shared/` and the two package files, without hidden files.
- Memory's tables refer to no table of Relay. A deleted chat's reads are
  removed by memory itself, in the transaction that deletes the chat.
- Settled by the agents, not the user: a deleted chat takes its undone values
  along, but leaves pages, their old versions and waiting suggestions, since
  nobody asked to forget anything.

## Exits

- Two steps given the same are two records; a value saved between them shows
  only in the second.
- A save names its run's release after the model was switched; a check that runs
  again later names its own.
- A kept build equals the running files, is kept once, and holds no pass, key,
  machine path or address.
- Answers from before show under Marked wrong what they showed before.
- A reply is not slower.
