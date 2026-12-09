# Chat voice
Status: active

## Goal

Relay's chat replies should read like a calm colleague talking, not like a
coding tool or a chatbot. The user asked on 2026-12-09 for chat that feels as
natural as ChatGPT, after research showed that a bare API call gets none of the
voice guidance ChatGPT and the Claude app add around the model.

Typical uses:

1. The user types "morning, slept badly lol". Relay answers with a short, kind
   sentence: no lists, no gushing, no "How can I assist you today?".
2. The user asks "what's DoF again?". Relay answers directly in a sentence or
   two, without praising the question or ending with a list of offers.
3. The user asks a research question in an app. The answer keeps its sources
   and qualifications and explains them in prose; a table or list appears only
   when it compares several items or gives steps.
4. The user gives a "Trading desk" bot the voice "blunt, numbers first, no
   small talk". That bot's replies follow it; normal chat keeps the default.
5. In normal chat the user once saved "keep it shorter". Later replies are
   shorter than the default voice would make them.
6. After 30 turns and a compaction, Relay sounds the same as at the start.

## Agreed behaviour

| ID | Required behaviour |
| --- | --- |
| V01 | Normal chat uses a calm colleague voice: friendly but neutral, plain words, prose by default, and reply length that follows the message. No praise of the question, pet names, gushing, or closing list of offers; at most one question per reply. |
| V02 | Sources, qualifications, the app actions Relay shows, and its evidence rules stay as they are. A table or list appears only when the content is a comparison, steps or several separate items. |
| V03 | Each bot has a Voice field in the Flutter bot dialog. When set, it replaces the default voice in that bot's conversations; Relay's tool and evidence rules still apply. When empty, the bot uses the default voice. |
| V04 | Inside a bot, its voice wins over a saved preference that conflicts with it; saved preferences fill in what the voice does not mention. In normal chat, saved preferences win over the default voice. |
| V05 | The model receives no coding-agent instructions from the agent runtime, in normal turns or in compaction. |
| V06 | The voice holds through long conversations, including after compaction. |

User decisions of 2026-12-09: the default is a calm colleague (not a casual
friend or a terse assistant); the voice is changed per bot through a field,
not through presets or sliders; a bot's voice wins over a conflicting saved
preference; tone checks run on Claude, and the user approved that small spend.

Not included: tone presets or sliders, a second model that rewrites replies,
fine-tuning, word-level sampling controls (the current hosted APIs no longer
offer them), and bot editing in the Windows browser fallback, which has none
today. OpenCode stays unforked.

## Approach

Remove before adding. Research on 2026-12-09 (kept outside the repository)
found that most of a natural voice comes from taking chatbot habits away, that
lists of banned words work poorly because naming a word can prompt it, and
that a short description of the voice with one or two example exchanges works
better. It also found that agent runtimes ship coding-agent prompts: the
OpenCode 2.3.0 binary contains "a coding agent harness" and "One word answers
are best". Whether that text reaches the model when Relay sets its own prompt
is not yet known.

So Relay first confirms what the model receives and removes any coding-agent
text. It then adds a short voice section, written in prose, that describes the
voice, says what the chat panel renders, and gives one or two example
exchanges. Phrases are banned only after they are seen in Relay's own replies.
A bot's voice text takes the place of the default voice section. Habits
trained into a model, such as em dashes, may remain; the user accepts that.

## Tone check

A small script sends about 10 fixed sample messages, covering uses 1 to 3, to
the configured Claude model (`claude-sonnet-5-5` by default). It counts praise
openers, offer closers, lists in casual replies, and reply length against
message length. It also runs one scripted conversation of about 30 turns
through a compaction. The user's spend approval covers one such run each time
the voice text changes, and no other runs. Each run's counts go in the commit
that changes the voice.

## Phases

### Phase 1 — Relay's voice, default and per bot

Prerequisites: this plan.

Probe first: capture the full system text of a normal turn and of a
compaction turn with the scripted provider. The result decides whether
coding-agent text has to be removed before the voice is added.

Outcome: V01 to V05, and a measured answer to whether V06 already holds.

Exit evidence:

- Automated tests show that a normal turn and a compaction turn carry the
  default voice section and none of OpenCode's coding-agent wording, and that a
  bot's Voice text replaces the default in that bot's requests.
- A recorded tone check run on Claude, including the long conversation.
- After a deploy the user approves, the user tries uses 1 to 5 on the Mac,
  including editing a bot's voice, and judges the replies natural.

Phase 1 closes V06 too when the long conversation scores like the short ones
and the user has not seen the voice fade.

### Phase 2 — Keep the voice in long chats

Prerequisite: Phase 1 evidence or the user's use shows the voice fading.
Otherwise this phase is dropped.

Outcome: V06. A short reminder near the end of the context every few turns,
matched to the user's message length and formality; compaction summaries
written in a neutral voice.

Exit evidence: the tone check's long conversation scores like the short ones,
and the user confirms use 6 on the Mac.

## Next

- Phase 1, starting with the probe of what the model receives.
- Link this plan from the prototype master plan as R29 when that plan has room
  under its word limit.
