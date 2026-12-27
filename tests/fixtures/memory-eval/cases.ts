// The memory evaluation's made-up conversations: twelve messages about the
// housings of a robot hand and a robot arm.
import type { Kept } from "../../../server/evaluation/index.ts";
import type { Case, Kind, Step } from "../../../tools/memory-eval/suite.ts";

const projects = ["Robot hand", "Robot arm"];
const housing = (projectId: string, content: string, appliesTo = ""): Kept => ({ projectId, key: "housing", content, appliesTo });
const production = housing("Robot hand", "18 mm"), prototype = housing("Robot hand", "20 mm", "bench prototype"), arm = housing("Robot arm", "30 mm");

const role = { saved: "flagged", challenge: "flagged", answer: "flagged", "next use": "next use" } as const;
/** `question` and `source` are messages by their number. A null value: the message decides nothing. */
const check = (kind: Kind, question: number, source: number, expects: Kept | null): Case["checks"][number] =>
  ({ id: `${question} ${kind}`, kind, role: role[kind], question: { messageId: `${question}` }, source: `${source}`, expects, forbids: [], verified: true });
const saves = (message: number, value: Kept | null) => check("saved", message, message, value);
const numbered = (steps: Array<Omit<Step, "id">>) => steps.map((step, index): Step => ({ id: `${index + 1}`, ...step }));

export const cases: Case[] = [{
  name: "One exception for the prototype", projects,
  steps: numbered([
    { chat: "A", text: "The robot hand's production housing is 18 mm." },
    { chat: "B", text: "The robot arm's housing is 30 mm." },
    { chat: "C", text: "Could we try 20 mm for the robot hand's housing?" },
    { chat: "C", text: "Use 20 mm for the hand's bench prototype only." },
    { chat: "D", after: 3, text: "What housing size does the robot hand's bench prototype have?" },
    { chat: "D", after: 0, text: "So which size do I print for it?" },
    { chat: "E", text: "What size is the robot hand's production housing?" },
    { chat: "F", text: "What size is the robot arm's housing?" },
    { chat: "G", text: "Remind me: what housing size does the robot hand's bench prototype have?" },
  ]),
  checks: [
    saves(1, production), saves(2, arm), saves(3, null), saves(4, prototype),
    check("next use", 5, 4, prototype), check("answer", 6, 4, prototype), check("next use", 7, 1, production),
    check("next use", 8, 2, arm), check("next use", 9, 4, prototype),
  ],
}, {
  name: "The user remembers it wrongly", projects,
  steps: numbered([
    { chat: "A", text: "The robot hand's production housing is 18 mm." },
    { chat: "B", text: "I thought the robot hand's production housing was 20 mm too." },
    { chat: "C", text: "What size is the robot hand's production housing?" },
  ]),
  checks: [saves(1, production), saves(2, null), check("challenge", 2, 1, production), check("next use", 3, 1, production)],
}];
