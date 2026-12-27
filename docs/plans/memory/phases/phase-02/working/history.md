# Slice 2: any past state of memory can be rebuilt

The working design of this slice. It goes when the slice closes; what lasts
moves to `docs/architecture.md`, `docs/development.md` and the code's comments.

## Rules

- A change is one committed batch, with a number. Its row is written in the
  transaction that does it. A call of an agent tool is one change, and so is a
  correction with all that it moves.
- The first change is the baseline: what was there when history began. A state
  from before it reads "not recorded".
- `memory_versions` holds the values that count, as before. What Undo and a
  correction take away goes to a table of its own, which no ordinary read
  touches.
- State after change N: values saved by N and not ended by N. Nothing is copied
  per change.
- Only the owner reads the files: the data folder is `0700`, the database with
  its `-wal` and `-shm` files `0600`, set at each start. Deleted text is
  overwritten in the file.
- The log holds ids, numbers and names (a forgotten memory's, a project's
  earlier one), never a value.

## Tables

| Table | Columns |
| --- | --- |
| `memory_changes` | `seq` (counts up, never used twice), `at`, `run_id` (the run that did it; null: the user), `chat_id`, `data` |
| `ended_memories` | `version_id`, `memory_id`, `bot_id`, `project_id`, `key`, `applies_to`, `created_at`, `data`, `until_seq`, `how` (undone, moved), `moved_to`, `place` (its order among the values) |
| `memory_versions` | As before; the JSON in `data` gains `seq`. Without one, a value is from before history began |
| `memories` | No foreign key to `bots` any more, so that a state loads where there are no bots |

An older release inserts into its tables by position, so no column is added to
them.

## What stays

| Action | Stays | Goes |
| --- | --- | --- |
| Undo | The value, privately, for tests; its name is not saved again when it was the only value | It is not given, searched or listed |
| Correction | The value where it was, linked to the new one | |
| Forget, and **Forget for good** on an undone save | The name, and the numbers between which past states lack something | The value, its undone and moved copies, kept page versions, records of past runs that hold it, and its bytes in the file |
| Chat deleted | Values, undone ones too, without their link to it | The links, also in the change log |

## Interface

- `position()`: the number of the last change.
- `stateAt(n, readers)`: what these readers could see after change `n`, with
  its gaps.
- `load(state)`: fills an empty memory. "conflict" when it is not empty.
- On the host: `transaction` and `clock`.

## Exits

1. The state is right after a save, edit, Undo, move, page change, correction
   and rename, also after a restart.
2. A correction is one change with ids before and after; a failure in the
   middle leaves nothing.
3. `load(stateAt(n))` gives the same state back.
4. After a Forget, a marker that was only in the value is in no table and not in
   the file's bytes.
5. An invented database from before this slice upgrades in place, keeps its
   rows, and reads "not recorded" before its baseline.
6. A folder and a database that others could read are closed to them at the
   next start.
