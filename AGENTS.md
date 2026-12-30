# Relay workspace instructions

Read the [prototype master plan](docs/plans/prototype/master-plan.md) before
planning or implementation. It holds the agreed requirements and the
prototype's open items; each plan it links keeps its own Next. At handoff,
change Next only when an item opens or closes, and delete closed items. Git
history shows what merged, and the live checkout what is deployed.

## Working rules

- Follow the current user request. A saved plan describes work; it does not
  independently authorize its execution.
- Preserve agreed product behavior. Resolve routine technical choices from
  evidence; ask about material product changes or missing external access.
- Build the smallest thing a current requirement needs. Add an abstraction
  only when a current requirement needs it; no speculative infrastructure.
- Avoid extra gates and validation for rare cases outside current usage. Keep
  checks that protect user data, credentials, and the agreed app boundaries.
- Keep documentation current and concise. Add comments only when they explain
  a decision that future development needs; test important behavior without
  duplicating implementation details or covering speculative cases.
- READMEs show outsiders what Relay does. Put building, testing, checks,
  measuring and publishing in the [development guide](docs/development.md),
  and plans in `docs/plans/`, never in a README.
- Keep application-specific behavior in each app's own project, never in this
  repository. Relay holds only the generic protocol, its built-in Browser
  and Files apps, and the Room example. Changes to another repository must
  follow that repository's instructions and source/runtime boundaries.
- Preserve unrelated changes and user data. Use synthetic fixtures for initial
  integration checks and distinguish source verification from live readiness.
- Keep credentials and private runtime data out of source control and logs.
  Preserve the plan's separation between service credentials and executable
  agent code.
- Run focused checks appropriate to the change. Record actual evidence and
  unverified behavior. Do not report a phase complete with required evidence
  missing.
- On WSL, run Flutter tests only with `tools/test-flutter`, never a bare
  `flutter test`: it keeps them under the [machine's shared test
  limits](docs/development.md#toolchain-and-checks), so that a test that never
  settles, or runs that overlap, cannot stall or restart WSL.
- When a unit of work is complete and checked, commit it on your own branch
  with the `smart-commit` skill; do not wait to be asked. The skill audits the
  change and holds the commit when something needs the user's decision.
  Without the skill, check the diff yourself for stale documents, leftover
  files and secrets. Merge into `main` and push only when the user asks.
- Work in your own worktree and branch. Use the main checkout only to merge,
  and bring your branch up to date with `main` before you merge. Never edit in
  the checkout that runs the services, and never point a test backend at the
  live records. Retire feature worktrees with `tools/remove-worktree <path>`
  so their published Flutter previews are cleaned up.
- Name a new worktree for its work, in two to four lowercase words joined by
  hyphens, such as `search-input`, so that a person reading the list knows
  what each one holds. Put a kind before those words when the work is not a
  feature or a fix: `plan-` for a plan, `record-` for a record of what was
  done, `check-` for a copy made to review a branch, `build-` for a copy made
  to publish a build. Its branch carries the same name; a `worktree-` that a
  tool puts in front is fine. Do not let a tool pick the name, as in `agent-`
  and an id: whoever starts a subagent creates its worktree under a name
  first and starts the subagent there. Do not rename a branch that a test
  build was published from.
- Build the Mac client with `tools/publish-flutter`, which leaves nothing on
  the Mac. Before you finish, remove anything else your session put on the Mac:
  build folders, test apps, and the settings and data of any test app.
- Read [docs/architecture.md](docs/architecture.md) before adding code, and
  put new code where it says. One command's output cuts it short, so read it in
  parts: "Areas", "Where new code goes", the "Boundaries" entries for the area
  you change and, for the Flutter client, "The Flutter shell". Some of those
  rules have no automatic check.
- The pre-commit hook runs the structure check. Its size limit asks for a
  look at what the file's changes cost, not for a split: follow
  [Large files](docs/architecture.md#large-files). Never move code only to
  pass the count, and never raise a recorded size yourself: report what the
  look found. A raise (one file at a time), an allow entry and a rule change
  are the orchestrator's or the user's decision; the orchestrator tells the
  user of each raise it makes.
- Keep machine paths, addresses and personal details out of tracked files.
  Local machine notes, when present, are in `~/.config/relay/machine.md`,
  outside the repository.

## Project records

Follow [docs/records-policy.md](docs/records-policy.md) for plans, records and
scratch files. Before every commit, stage the change and run
`python3 tools/check_records.py --staged`; do not commit if it fails.
