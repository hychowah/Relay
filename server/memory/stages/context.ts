import type { Memory, MemoryVersion } from "../../../shared/types.ts";
import { type Context, type GivenMemory, type GivenValue, localDay, memoryScopes, type Reading, scopeOf } from "./contracts.ts";

const width = (memory: Memory) => memoryScopes.indexOf(scopeOf(memory));

const forAgent = (version: MemoryVersion): GivenValue => ({
  content: version.content,
  ...(version.appliesFrom ? { appliesFrom: version.appliesFrom } : {}),
  ...(version.open ? { open: true } : {}),
  ...(version.origin === "inferred" ? { inferred: true } : {}),
  stated: localDay(version.statedAt),
});

const memoryForAgent = (memory: Memory): GivenMemory => ({
  id: memory.id, scope: scopeOf(memory), key: memory.key,
  ...(memory.appliesTo ? { appliesTo: memory.appliesTo } : {}),
  ...forAgent(memory),
  ...(memory.planned.length ? { planned: memory.planned.map(forAgent) } : {}),
});

export const context: Context = {
  limit: 24_000,

  guidance: "The latest user message overrides memories, and memories override contradictory old history; do not infer forgotten facts again from archives. A memory with appliesTo holds only in that case and beats the general one there; a value with appliesFrom holds only from then on; an open one is undecided, so do not pick a value for it. A project's memory beats a bot's, and a bot's beats a shared one; if two that apply equally disagree, or a project's memory and its page, show both and ask. A project's page is the user's own summary: change it only by project_page_suggest.",

  value: forAgent,
  memory: memoryForAgent,

  /** By scope, the narrowest first, and then the newest first. One that does not fit leaves its room to a shorter one after it. */
  fit(found) {
    const memories: GivenMemory[] = [];
    const reading: Reading = { returned: [], included: [], leftOut: [], characters: 0 };
    for (const memory of found.toSorted((a, b) => width(b) - width(a) || b.statedAt.localeCompare(a.statedAt))) {
      const entry = memoryForAgent(memory), ids = [memory, ...memory.planned].map((version) => version.versionId);
      const size = JSON.stringify(entry).length;
      reading.returned.push(...ids);
      if (reading.characters + size > context.limit) { reading.leftOut.push(memory.versionId); continue; }
      reading.characters += size;
      memories.push(entry);
      reading.included.push(...ids);
    }
    return { memories, reading };
  },

  /** The others say what each is about only where the agent has to choose among them. */
  projects: ({ own, chosen, others, moved }) => ({
    project: own ? { name: own.name, chosenBy: chosen ? "user" : "relay", page: own.page } : null,
    otherProjects: chosen ? others.map(({ name }) => ({ name })) : others,
    ...(moved.length ? { movedByUser: moved.map(({ message, project }) => ({ message: message?.slice(0, 200), project })) } : {}),
  }),
};
