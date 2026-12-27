# Slice 4: a flag becomes a private test case

Someone reports that an answer was wrong. Without another step Relay then holds
a private candidate: what was asked and given, by which release, up to which
state of memory, what would have been right if a fixed rule finds it, and what
is missing for a later replay. A person confirms, corrects or dismisses it.

## Tables, all in `server/evaluation/`

| Table | Holds |
| --- | --- |
| `flags` | Each report: the answer, who, a note, when, the later message where the mistake came to light, and the values that a correction moved. It replaces `wrong_answers` |
| `cases` | One for each answer in question, with its status. One in status `preparing` is the queue: no other list of work exists |
| `case_revisions` | Numbered versions of a case's inputs, of its expected results and of its membership, each part on its own |
| `case_refs` | The values and chats that a case still needs |
| `case_forgotten` | The ids of messages, searches and pages that say something the user forgot |

## Rules

- A report and its case are written in one transaction. Preparation follows
  once no reply is under way, and again after a start.
- A case holds ids, not copies, except the bot's text and what a person wrote.
  Its inputs are what the questioned step could see. What is known only since
  stands apart from them.
- The step comes from the record of slice 3. Without one the case says so.
- Only a person sets a check to verified.
- A case needs its values and chats until it is dismissed, withdrawn or deleted.
  Memory asks for these values before it erases one with a chat or an Undo.
- A Forget takes its words out of notes and checks, and a case shows no
  message that says them. A chat takes its cases along.
- Cases are off where the data folder lies in a Git checkout or is open to
  other accounts. Marks work everywhere.

## Exits

- An answer flagged three turns later by the user, then by the agent, then a
  restart: one candidate, two reports, the original state.
- After a page change and a new release the case still names the old ones.
- Undoing the only flag stops the preparation.
- A Forget leaves no word of the value in a case or in the file.
- A stop at any moment leaves one candidate after the next start.
- The scripted evaluation creates no case.
