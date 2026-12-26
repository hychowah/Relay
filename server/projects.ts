import type { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import type { SavedRun, Store } from "./store.ts";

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

/** The agent's side of projects: it reads its conversation's own project and suggests changes to the page. */
export function agentProjects(store: Store) {
  return {
    /**
     * The run's project with its page or, in a conversation with none, the
     * names the agent may suggest one from. A waiting suggestion is left out,
     * so that no answer takes a draft for a decision.
     */
    given(run: SavedRun) {
      if (!run.projectId) return { project: null, projects: store.projects.list().map((project) => project.name) };
      const { name, page } = store.projects.get(run.projectId)!;
      return { project: { name, page } };
    },

    /** Suggests a page, or gives the one that waits, which the agent must name to replace it. */
    suggestPage(run: SavedRun, input: Record<string, unknown>) {
      const project = run.projectId ? store.projects.get(run.projectId)! : undefined;
      if (!project) throw new Error("This conversation has no project. Only the user can choose one.");
      if (!project.page.version) throw new Error("The user writes the first version of the page. Offer a draft only if they ask for one.");
      if (project.suggestion && project.suggestion.id !== input.replaces) return {
        waitingId: project.suggestion.id, waitingText: project.suggestion.text,
        next: "Nothing was suggested, because this draft already waits for the user's review on the project's screen. If it does what yours would, tell them so. If not, make your change to waitingText and suggest again, with waitingId as replaces.",
      };
      const suggestion = store.projects.suggest(project.id, Number(input.version), pageField(input.text), run.conversationId);
      if (!suggestion) throw new Error("The page has changed. Start again from the page as it is now.");
      return { suggestionId: suggestion.id, projectId: project.id, projectName: project.name };
    },
  };
}
