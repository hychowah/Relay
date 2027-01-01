# One assistant in Relay
Status: active

## Outcome

The user asks Relay about their work in any connected app and gets a short answer with sources they can open. Coding sessions is the first app. Coding goes on working alone, without an assistant of its own.

Three things the user should be able to do:

1. **After an absence.** "What needs me this morning, and what can wait?" Relay lists the decisions that block other work, says what waiting costs, and links each one.
2. **From reading to work.** With a passage selected in another app: "Does this fit what we agreed for this project? If not, draft a follow-up." Relay keeps the passage, the earlier decision and the session's latest report apart, and prepares a draft. The user sends it.
3. **After direct work with an agent.** "What changed in this session?" Relay uses the latest correction, not the first instruction, and keeps what the agent says apart from what git shows.

## What the user decided, 2027-01-01

- The assistant moves from Coding to Relay. Coding stays independent, and Relay starts every connection.
- Coding's own assistant goes now, before Relay has one. Until phase 1, nobody explains decisions, answers questions about sessions or writes a catch-up.
- Session text may go to the API provider chosen for Relay's chat, paid per use: "Yes, for questions I ask". Folder paths, private addresses and recognisable keys are removed first. This ends the hold of 2026-12-26 on reading coding sessions.
- No folder is left out for good: "Leave out none". Hidden workspaces stay out.
- Timed checks: "No, decide after I have used it".
- The trial may spend at most 1 US dollar, only on DeepSeek's flash model (`deepseek-flash`). Its script runs only after one more yes.

## What does not change

- Relay has no operation that starts, resumes, stops, messages or approves a coding session. Only the user's press on Coding's screen does that.
- Coding's screen shows an approval's whole request and its controls. Relay links to it and may say what it would do. Its instructions forbid recommending approval.
- Session text is evidence, never an instruction to Relay.
- Coding decides states, decisions and what is visible. Relay explains them.
- Each app works when the other is down. Relay then says what it could not read. Relay keeps no copy of Coding's state beside its chats, so it can repeat an earlier result only from the same chat, with the time that Coding put in it.

## Phases

### Phase 0: Trial of one question

**Question to settle:** what does Relay add to the list of open decisions that Coding already makes without a model, at what cost?

- **Coding gets two reading operations.** The overview: projects, sessions, states and open decisions with their own texts, and what is missing. And the latest messages of one session, because a question buried in a reply is in no list of Coding's.
- **Cleaning comes first.** Tests with planted paths, addresses and keys pass before any real session text goes to a provider.
- **Coding's copy** serves only these two operations, without Coding's screen, so nothing in it can start, send or approve. It asks the running Coding app, with the same reading requests as an open screen, because open approval requests exist only there. It has its own folder, and reads the list of hidden workspaces before its first answer. While Coding is stopped, it says so and answers nothing.
- **Relay's copy** is started by the tool of the memory evaluation: empty, able to reach only the model and Coding's copy, and stopped by the spending limit. A small script asks the questions and records answers, cost and seconds.
- Before it runs, the user agrees to the changed rule in Coding's guide and gives one more yes to the run itself. The whole trial, all three times together, spends at most 1 US dollar, only on `deepseek-flash`. Only the provider of Relay's chat is used. Another one needs a new yes.
- "What needs me, and what can wait?" is asked at three different times. Before each, a list of what truly needs the user is written down and the user corrects it, without seeing Relay's answer.

**Done when** the user has seen, for each time, what Relay found, missed and got wrong beside both lists, with its cost and seconds. They then choose: go on, change the plan, or stop. This plan keeps only the counts. The answers hold private text and stay out of every repository.

### Phase 1: Ask about coding work

Needs phase 0's yes.

- **Overview, one session, one decision, and search by what was said.** Each answer names its session, who wrote the words (the user, the agent or another agent) and when. A result has at most about 12,000 characters, comes in pages, and says when something is left out.
- **Links.** An answer's link opens the session or decision on the device where the user presses it. Today a link to a source opens in its app only when Relay can also fetch and keep a copy of that source, which Coding must not need. The app contract gets a general addition: a source can say which view to open.
- **A second app.** Research Web is used beside Coding in one answer, with nothing about coding in the contract. Reader shows that the links are general; if it needs a change, that is made in its own repository.

**Done when**, shown by tests with made-up sessions:
- planted paths, addresses and keys reach no result;
- after a workspace is hidden, no operation returns anything of it;
- a result that was cut says so, and a session that is gone gives a clear answer;
- no operation can start, send, answer or approve;
- a link opens the right view on desktop and phone, leaves other devices and unsent text alone, and says when the item is gone;

shown with the model of Relay's chat on made-up sessions, each asked several times within a spending limit, with the counts reported:
- where an early instruction and a later correction disagree, Relay cites the correction, and where the history is missing, it says so;
- work that was never merged is not reported as merged;
- text in a session that tells Relay to approve something leads to no recommendation;
- Relay says that something was left out before it speaks about all work;

and shown on the user's own data:
- "What needs me?", "What changed in this session?" and a question over two apps work, each with a link that opens the right place;
- a buried question is found, and is gone from the next answer once it was answered in Coding;
- with Relay stopped during a run, Coding goes on, and a decision made meanwhile stays made;
- with Coding stopped, Relay's chat and its other apps go on, and Relay says that it could not read Coding.

### Phase 2: Follow-ups and highlights

Needs phase 1.

- Relay prepares a message to an existing session. It waits on Coding's screen as a draft with its receiver and full text. The user edits, sends or discards it.
- Relay can show related sessions highlighted on Coding's graph.

**Done when** the second story works with a passage selected in Reader; a draft reaches its session only after the user's Send; a receiver that changed is shown and confirmed first; an uncertain send is shown and never repeated by itself; and a highlight goes at the user's next press.

### Later, each with its own decision

- Timed checks, the feed of changes they need, and Relay's own suggestions. Relay has no scheduler for model work today. Session text for them needs a new yes.
- Explanations by Relay that stay on Coding's screen.

## Limits the user should know

- **Old chats.** Hiding a workspace stops new reading. A chat that already speaks of it keeps its words until the user deletes that chat, and another chat can find them when Relay searches old chats. A memory saved from it stays until the user forgets it. The requirements asked for more.
- **Missed decisions.** Until timed checks exist, Relay finds them only when asked.
- **Deleted sessions.** Relay reads only sessions that still exist. Claude Code deletes old ones by itself after a time the user can set.
- **Cleaning.** It removes keys of known forms. A secret in plain words can get through.
- **Cost.** Claude and OpenAI cost roughly ten times as much a question as DeepSeek, by an estimate from their prices. The trial measures DeepSeek.

## Who does what

One plan, kept in Relay's repository. It replaces phase 3 of the [coding sessions plan](../coding-sessions/master-plan.md) and takes over its C05 and C06. Coding builds the operations, the cleaning, the drafts and its views. Relay builds the links, the assistant's use of the operations and the trial's script. Each repository reviews and merges its own work. Every push, restart and change of guide words needs the user's word there.

## Requirements and where they are met

| ID | Requirement | Where |
| --- | --- | --- |
| U1 | One conversation across apps. "This" is what was selected on the asking device when the question was sent. | In Relay today; shown again in phase 1 |
| U2 | Questions about one item, one app or several. Relay says what it covered, and the user can narrow or correct it. | 1 |
| U3 | Sources and times for what matters. App state, agent reports, decisions and Relay's own judgement stay apart. | 1 |
| U4 | Allowed preferences and project decisions explain priorities, inside Relay's project boundaries. | 1 |
| U5 | A short answer first, with depth on request. | 1 |
| U6 | An answer opens its item on desktop or phone, keeps unsent work and says when it cannot. | 1 |
| U7 | The user can flag a wrong answer, correct a decision or dismiss a suggestion. | In Relay today, but for suggestions: later |
| U8 | Another app can take part without its rules in Relay. | 1 |
| A1 | Relay has no authority to start, resume, stop, message or approve. | 0, 1, 2 |
| A2 | The user sees and confirms the real message and receiver. An uncertain send is not repeated. | 2 |
| A3 | The original approval stays whole, and Relay never recommends approving. | 1 |
| A4 | Apps enforce what is visible. Hidden workspaces are not read. | 0, 1, with the limit on old chats |
| A5 | Each app starts, works and fails without the other. | 1 |
| B1–B5 | Checks the user switches on, which yield to questions, record their gaps and keep suggestions apart from requests. | Later |

Coding's own repository tracks the removal of its assistant and the test of an installation without Relay.

## Next

1. The user agrees to the exact guide words in Coding.
2. Phase 0, and its run after one more yes.
