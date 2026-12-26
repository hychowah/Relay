import type { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import type { Run } from "../shared/types.ts";
import { tidy } from "./memory-store.ts";
import { undecided } from "./project-store.ts";
import type { SavedRun, Store } from "./store.ts";
import { namesOne, plain } from "./word-search.ts";

/** The most a page holds: about one screen, and it is given to the model at every step. */
const pageLimit = 4000;

function nameField(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) throw new HTTPException(400, { message: "Name is required." });
  return value.trim().slice(0, 80);
}

function pageField(value: unknown): string {
  if (typeof value !== "string") throw new HTTPException(400, { message: "The page needs its text." });
  const text = value.trim();
  if (text.length > pageLimit)
    throw new HTTPException(400, { message: `Keep the page under ${pageLimit} characters. This one has ${text.length}.` });
  return text;
}

/** The user's own project routes: the projects, each one's page and suggestion, and which project a conversation is in. */
export function addProjects(app: Hono, store: Store) {
  const project = <T>(found: T | undefined): T => {
    if (!found) throw new HTTPException(404, { message: "Project not found." });
    return found;
  };
  app.get("/api/projects", (c) => c.json(store.projects.list()));
  app.post("/api/projects", async (c) => c.json(store.projects.create(nameField((await c.req.json()).name)), 201));
  app.post("/api/projects/:id", async (c) =>
    c.json(project(store.projects.rename(c.req.param("id"), nameField((await c.req.json()).name)))));
  app.put("/api/projects/:id/page", async (c) => {
    const { version, text } = await c.req.json() as Record<string, unknown>;
    const { id } = project(store.projects.get(c.req.param("id")));
    const saved = store.projects.savePage(id, Number(version), pageField(text));
    if (!saved) throw new HTTPException(409, { message: "The page has changed since you opened it. Look at it again before you change it." });
    return c.json(saved);
  });
  app.post("/api/projects/:id/suggestion/:suggestionId", (c) => {
    const saved = store.projects.acceptSuggestion(c.req.param("id"), c.req.param("suggestionId"));
    if (!saved) throw new HTTPException(409, { message: "This suggestion is gone: the page, a memory or the suggestion has changed since." });
    return c.json(saved);
  });
  app.delete("/api/projects/:id/suggestion/:suggestionId", (c) => {
    store.projects.dismissSuggestion(c.req.param("id"), c.req.param("suggestionId"));
    return c.body(null, 204);
  });
  app.put("/api/conversations/:id/project", async (c) => {
    const id = c.req.param("id"), { projectId } = await c.req.json() as Record<string, unknown>;
    if (!store.conversation(id)) throw new HTTPException(404, { message: "Conversation not found." });
    if (projectId !== null) project(store.projects.get(String(projectId)));
    if (store.activeRun(id)) throw new HTTPException(409, { message: "Wait for the current reply before changing the project." });
    return c.json(store.setProject(id, projectId as string | null));
  });
}

/**
 * The agent's side of projects: it puts each question in one, unless the user
 * chose one for the conversation, reads another that the user names, and
 * suggests changes to its own project's page. `correct` is the user's say on
 * where a question was put.
 */
export function agentProjects(store: Store) {
  const named = (name: unknown) => {
    const projects = store.projects.list();
    const found = projects.find((project) => tidy(project.name) === tidy(String(name)));
    if (!found) throw new Error(`There is no project of that name. The projects: ${projects.map((project) => project.name).join(", ") || "none"}.`);
    return found;
  };
  /** Whether the user's own message names the project, whatever else asks for it. */
  const saidIn = (run: SavedRun, project: { id: string; name: string }) => namesOne(
    store.snapshot(run.conversationId)!.messages.find((message) => message.id === run.messageId)!.text, project.name,
    store.projects.list().filter(({ id }) => id !== project.id).map(({ name }) => name));
  /** What a page says first, for the agent to know the project by. */
  const about = (page: string) => page.split("\n").map((line) => line.trim()).find((line) => line && !line.startsWith("#"))?.slice(0, 200) ?? "";

  /**
   * Moves an ended question, with what it saved in its project, to the one
   * the user says is right. An earlier question that the agent filed with it,
   * to save what that one said, goes along, and from then on the two are
   * treated as one. Gives the runs still to be checked there: none when
   * anything they said was saved in a project, by them or by a later answer,
   * or has since been forgotten.
   */
  function correct(run: Pick<SavedRun, "id" | "conversationId" | "messageId" | "projectId">, projectId: string | null): string[] {
    const project = projectId === null ? null : store.projects.get(projectId);
    if (project === undefined) throw new HTTPException(404, { message: "Project not found." });
    if (store.conversation(run.conversationId)!.projectId)
      throw new HTTPException(409, { message: "You chose this chat's project. Change it at the top of the chat." });
    const from = run.projectId ?? null;
    if (from === projectId) return [];
    const { runs, tools, memoryVersions } = store.snapshot(run.conversationId)!;
    const made = (name: string) => tools.filter((tool) => tool.name === name).map(({ runId, input, output }) => ({
      ...input as { scope?: string }, ...output as { versionId?: string; sourceMessageId?: string; suggestionId?: string } | null, runId }));
    const saves = made("memory_save");
    const together = runs.filter((item) => item.id === run.id || item.messageId && (item.projectId ?? null) === from &&
      saves.some((save) => save.runId === run.id && save.sourceMessageId === item.messageId));
    const settled = saves.some(({ runId, sourceMessageId, scope, versionId }) => versionId && (scope === "project" || !memoryVersions[versionId]) &&
      together.some((item) => sourceMessageId ? item.messageId === sourceMessageId : item.id === runId));
    for (const { runId, suggestionId } of made("project_page_suggest"))
      if (from && suggestionId && together.some((item) => item.id === runId || saves.some((save) => save.runId === runId && save.sourceMessageId === item.messageId)))
        store.projects.dismissSuggestion(from, suggestionId);
    const moved = from !== null && together.map((item) => store.memory.move(item, from, project)).includes(true);
    const ids = together.map((item) => item.id);
    for (const id of ids) store.projects.place(id, projectId, "user");
    return project !== null && !moved && !settled ? ids : [];
  }

  return {
    /**
     * The question's project with its page, the others by name, with what each
     * is about where the agent has to choose among them, and the chat's earlier
     * messages that the user moved, which the agent's own replies still say are
     * elsewhere. A waiting suggestion is left out, so that no answer takes a
     * draft for a decision.
     */
    given(run: SavedRun) {
      const all = store.projects.list(), own = all.find((project) => project.id === run.projectId);
      const chosen = Boolean(store.conversation(run.conversationId)!.projectId);
      const { messages, runs } = store.snapshot(run.conversationId)!;
      const moved = runs.filter((item) => item.projectFirst).map((item) => ({
        message: messages.find((message) => message.id === item.messageId)?.text.slice(0, 200), project: item.projectName ?? null }));
      return {
        project: own ? { name: own.name, chosenBy: chosen ? "user" : "relay", page: own.page } : null,
        otherProjects: all.filter((project) => project !== own).map(({ name, page }) => chosen ? { name } : { name, about: about(page.text) }),
        ...(moved.length ? { movedByUser: moved } : {}),
      };
    },

    /**
     * Puts the running question in a project or, with no name, in none. Once
     * only, and not after a save, so that going from one project to the next
     * never shows the agent one that the user did not name. With `earlier`, it
     * instead moves the question with those words to the project the user names
     * now, and the running one goes along only while nobody has settled it.
     * Nothing is checked again then: the agent, which is still answering, saves
     * what is missing.
     */
    use(run: SavedRun, input: Record<string, unknown>) {
      const chosen = store.conversation(run.conversationId)!.projectName;
      if (chosen) throw new Error(`The user chose ${chosen} for this chat. Only they can change it, at the top of the chat.`);
      const project = String(input.project).trim() ? named(input.project) : null;
      const words = plain(String(input.earlier ?? ""));
      if (words) {
        const button = "Ask the user to press Wrong project under the reply to that message";
        if (!project) throw new Error(`${button} and to choose No project.`);
        if (!saidIn(run, project)) throw new Error(`The user's latest message does not name ${project.name}. Ask them which project the earlier message was for.`);
        const { messages, runs, tools } = store.snapshot(run.conversationId)!;
        const own = tools.filter((tool) => tool.runId === run.id);
        // What an app shows must not be able to move the user's decisions.
        if (own.some((tool) => tool.name.startsWith("app_"))) throw new Error(`This works only before any app call. ${button}.`);
        const text = (item: Run) => plain(messages.find((message) => message.id === item.messageId)?.text ?? "");
        const holding = runs.filter((item) => item.id !== run.id && text(item).includes(words)), exact = holding.filter((item) => text(item) === words);
        const fits = exact.length ? exact : holding, meant = fits.at(-1);
        if (!meant) throw new Error("earlier must be copied exactly from the user's message that was for this project.");
        if (fits.some((item) => text(item) !== text(meant))) throw new Error(`More than one message has those words. Copy the whole message that decided it. ${button} if that does not help.`);
        // The same message sent twice moves as one.
        const elsewhere = fits.filter((item) => item.projectId !== project.id);
        if (!elsewhere.length && !undecided(meant)) throw new Error(`That message is in ${project.name} already, so nothing was moved. For the latest message, call this without earlier.`);
        for (const { id } of elsewhere) correct(store.run(id)!, project.id);
        if (!elsewhere.length) store.projects.place(meant.id, project.id, "agent");
        if (run.projectBy !== "agent") store.projects.place(run.id, project.id, "carried");
        return { project: project.name, moved: elsewhere.length > 0, sourceMessageId: meant.messageId };
      }
      if (run.projectBy === "agent" && (project?.id ?? null) !== (run.projectId ?? null))
        throw new Error("You already settled this message's project, and a message has one. Ask the user to send what is for another project in a message of its own or, if you settled it wrongly, to press Wrong project under your reply.");
      store.projects.place(run.id, project?.id ?? null, "agent");
      return { project: project?.name ?? null };
    },

    /** Another project to compare with, by `read`. The user's message must name it. */
    other(run: SavedRun, input: Record<string, unknown>) {
      const project = named(input.project);
      if (project.id !== run.projectId && !saidIn(run, project))
        throw new Error(`The user's latest message does not name ${project.name}. If the answer needs it, ask them.`);
      return project;
    },

    correct,

    /** Suggests a page, or gives the one that waits, which the agent must name to replace it. */
    suggestPage(run: SavedRun, input: Record<string, unknown>) {
      const project = run.projectId ? store.projects.get(run.projectId)! : undefined;
      if (!project) throw new Error("This message is in no project. Call project_use first, or ask the user which project they mean.");
      if (!project.page.version) throw new Error("The user writes the first version of the page. Offer a draft only if they ask for one.");
      if (project.suggestion && project.suggestion.id !== input.replaces) return {
        waitingId: project.suggestion.id, waitingText: project.suggestion.text,
        next: "Nothing was suggested, because this draft already waits for the user's review on the project's screen. If it does what yours would, tell them so. If not, make your change to waitingText and suggest again, with waitingId as replaces.",
      };
      const suggestion = store.projects.suggest(project.id, Number(input.version), pageField(input.text), run.conversationId);
      if (!suggestion) throw new Error("The page has changed. Start again from the page as it is now.");
      store.projects.settle(run);
      return { suggestionId: suggestion.id, projectId: project.id, projectName: project.name };
    },
  };
}
