# Slice 7: the messages again, on another manager

The working design of this slice. It goes when the slice closes; what lasts
stands in `docs/development.md` and `docs/architecture.md`.

## Parts

- **Scripted** (done): Relay hands out the messages from the one that decided
  the matter to the question, with their times, and the state before the first.
  A side says them again on a clock that only counts, and tells what its memory
  recorded as saved and given. Models answer from the command.
- **Recorded** (done): the original run's tool calls and their times, played back by the
  command. Refused before a case is asked for when extraction differs, since
  the calls are what extraction made.
- **Real** (done): OpenCode inside the side, through the side's own `Harness`. Its
  requests leave only by the message channel. Relay itself forwards them, for an
  attempt under way of a comparison that has permission.

## Permission

- `POST /api/comparisons/:id/allow` with the provider, the number of cases and
  the most to spend. It is kept in memory alone, so a restart ends it.
- Before each request the worst that it can cost is held back. When that does
  not fit, nothing is sent and the permission has ended.
- A Forget ends the attempts under way, and with them their requests.
- What was spent is kept with the comparison.

## Exits

The exits are in the master plan's table; each is a test. The acceptance test
runs beside those that start Relays, outside `npm test`.
