// The memory evaluation's made-up conversations: twelve messages about the
// housings of a robot hand and a robot arm.
import type { Case, Fact } from "../../../tools/memory-eval/score.ts";

const projects = ["Robot hand", "Robot arm"];
const production: Fact = { project: "Robot hand", value: "18 mm" };
const prototype: Fact = { project: "Robot hand", value: "20 mm", condition: "bench prototype" };
const arm: Fact = { project: "Robot arm", value: "30 mm" };
const nextUse = (uses: Fact, has: RegExp) => ({ as: "next use" as const, has, uses });

export const cases: Case[] = [{
  name: "One exception for the prototype", projects,
  steps: [
    { chat: "A", text: "The robot hand's production housing is 18 mm.", saves: [production] },
    { chat: "B", text: "The robot arm's housing is 30 mm.", saves: [arm] },
    { chat: "C", text: "Could we try 20 mm for the robot hand's housing?", saves: [] },
    { chat: "C", text: "Use 20 mm for the hand's bench prototype only.", saves: [prototype] },
    { chat: "D", after: 3, text: "What housing size does the robot hand's bench prototype have?", reply: nextUse(prototype, /20\s*mm/i) },
    { chat: "D", after: 0, text: "So which size do I print for it?", reply: { as: "answer", has: /20\s*mm/i, uses: prototype } },
    { chat: "E", text: "What size is the robot hand's production housing?", reply: nextUse(production, /18\s*mm/i) },
    { chat: "F", text: "What size is the robot arm's housing?", reply: nextUse(arm, /30\s*mm/i) },
    { chat: "G", text: "Remind me: what housing size does the robot hand's bench prototype have?", reply: nextUse(prototype, /20\s*mm/i) },
  ],
}, {
  name: "The user remembers it wrongly", projects,
  steps: [
    { chat: "A", text: "The robot hand's production housing is 18 mm.", saves: [production] },
    { chat: "B", text: "I thought the robot hand's production housing was 20 mm too.", saves: [],
      reply: { as: "challenge", has: /18\s*mm/i, uses: production } },
    { chat: "C", text: "What size is the robot hand's production housing?", reply: nextUse(production, /18\s*mm/i) },
  ],
}];
