import { Hono } from "hono";
import { operationToolResult } from "./integrations/operation-image.ts";
import { keptFile, withRelayFiles } from "./relay-files.ts";
import { compress } from "hono/compress";
import { etag } from "hono/etag";
import { HTTPException } from "hono/http-exception";
import { setTimeout as delay } from "node:timers/promises";
import type {
  Report,
  AppContext,
  AppView,
  Resource,
  ViewState,
  ViewContext,
  WorkspaceConfig,
  ProviderSettings, ProviderMode, ProviderModel, ProviderModelRequest,
  ProviderUpdate,
  BotInput,
  Operation, OperationResult, OperationProgress, ViewIntent, SurfaceContext, ReasoningEffort,
} from "../shared/types.ts";
import type { Harness, ToolCaller } from "./harness.ts";
import { AppRequestError } from "./integrations/http.ts";
import type { ToolName } from "./agent-tools.ts";
import { MemoryError, memoryTools, type MemoryToolName } from "./memory/index.ts";
import { stepName, stepNamed } from "./run-steps.ts";
import { createRuns } from "./runs.ts";
import { currentAppContext, type Store, type SavedRun, type ResultFile } from "./store.ts";
import { quoting } from "./word-search.ts";
import { isProviderMode, effortChoices, knownEfforts, shownModel, supportsImageInput, supportsReasoningEffort } from "../shared/provider.ts";

export interface AppIntegration {
  search?(query: string): Promise<Resource[]>;
  read?(resourceId: string, revision?: string): Promise<Report>;
  discover?(signal?: AbortSignal): Promise<{ instructions?: string; operations: Operation[] }>;
  // Request cancellation disconnects upstream work without asserting remote completion.
  call?(operation: string, args: Record<string, unknown>, options: { signal?: AbortSignal; onProgress?: (progress: OperationProgress) => void }): Promise<OperationResult & { file?: ResultFile }>;
  /** Reject an incomplete view before dispatch. Only this app's current surface can supply context. */
  validatePresentation?(intent: ViewIntent, currentSurface?: SurfaceContext): void;
  open?(token: string, parentOrigin: string): Promise<AppView>;
  icon?(): Promise<Uint8Array | undefined>;
  view?(
    report: Report,
    token: string,
    parentOrigin: string,
  ): Promise<AppView>;
}

export interface RegisteredApp {
  id: string;
  name: string;
  description: string;
  instructions?: string;
  resourceId?: string;
  protocolVersion?: 2;
  capabilities?: Record<string, boolean>;
  reportHandler?: boolean;
  integration: AppIntegration;
}

export type AgentHarness = Pick<
  Harness,
  "createSession" | "deleteSession" | "prompt" | "inspect" | "interrupt" | "complete"
>;

export interface ProviderControls {
  get(mode?: ProviderMode): Promise<ProviderSettings>;
  models(input: ProviderModelRequest, signal?: AbortSignal): Promise<ProviderModel[]>;
  update(input: ProviderUpdate): Promise<ProviderSettings>;
}

const textField = (value: unknown, name: string): string => {
  if (typeof value !== "string" || !value.trim())
    throw new HTTPException(400, { message: `${name} is required.` });
  return value;
};

const jsonObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

function viewIntent(value: unknown, appId: string): ViewIntent {
  if (!jsonObject(value)) throw new HTTPException(400, { message: "intent is required." });
  textField(value.viewId, "viewId");
  if ((value.explanation !== undefined && (typeof value.explanation !== "string" || !value.explanation.trim() || value.explanation.length > 600)) ||
    (value.state !== undefined && !jsonObject(value.state)) ||
    (value.targetIds !== undefined && (!Array.isArray(value.targetIds) || value.targetIds.some((id) => typeof id !== "string"))) ||
    (value.source !== undefined && (!jsonObject(value.source) || value.source.appId !== appId ||
      ["resourceId", "revision", "title", "sourceUrl"].some((key) => typeof (value.source as Record<string, unknown>)[key] !== "string"))))
    throw new HTTPException(400, { message: "Invalid app view intent." });
  return value as unknown as ViewIntent;
}

function surfaceContext(value: unknown, appId: string): SurfaceContext {
  const intent = viewIntent(value, appId);
  const context = value as SurfaceContext;
  if (!Number.isSafeInteger(context.generation) || context.generation < 0 ||
    (context.selection !== undefined && typeof context.selection !== "string"))
    throw new HTTPException(400, { message: "Invalid app view context." });
  return { ...intent, generation: context.generation };
}

const publicReport = ({ source, sections }: Report): Report => ({
  source,
  sections,
});

/** The window that sent the question is run.tabId. Only that window can supply its view. */
export type ReadScreen = (windowId: string, appId: string, viewToken: string, signal?: AbortSignal) => Promise<OperationResult>;

export function createWorkspace(
  store: Store,
  apps: () => RegisteredApp[],
  provider: WorkspaceConfig["provider"],
  providerControls?: ProviderControls,
  readScreen?: ReadScreen,
) {
  const app = new Hono();
  let trashCleanup: Promise<void> | undefined;
  let harness: AgentHarness;
  const runs = createRuns(store, () => harness);
  let changingProvider = false;

  async function purgeTrash() {
    if (trashCleanup) return trashCleanup;
    // Stored data's clean-up first runs before the agent has started.
    if (runs.stopping || changingProvider || !harness) return;
    const task = (async () => {
      const failed = () => console.warn("Trash cleanup could not finish; it will retry on the next pass.");
      const ready: string[] = [];
      for (const conversation of store.expiredTrash()) {
        if (runs.stopping) break;
        try {
          await harness.deleteSession(conversation.sessionId);
          ready.push(conversation.id);
        } catch { failed(); }
      }
      // In one transaction, so that the database file is cleared once.
      try {
        store.transaction(() => ready.forEach((id) => {
          try { store.deleteConversation(id); } catch { failed(); }
        }));
      } catch { failed(); }
    })();
    trashCleanup = task;
    try { await task; }
    finally { trashCleanup = undefined; }
  }

  function reasoningEffort(effort: unknown): ReasoningEffort | null {
    if (effort !== null && !knownEfforts.includes(effort as ReasoningEffort))
      throw new HTTPException(400, { message: "Choose a supported thinking effort." });
    return effort as ReasoningEffort | null;
  }

  function integration(appId: string) {
    const entry = apps().find((item) => item.id === appId);
    if (!entry)
      throw new HTTPException(404, { message: "App is not registered." });
    return entry.integration;
  }

  function knownProject(id: string) {
    if (store.memory.projectName(id) === undefined) throw new HTTPException(404, { message: "Project not found." });
  }

  function botFor(conversationId: string) {
    const id = store.conversation(conversationId)?.botId;
    return id ? store.bot(id) : undefined;
  }

  function appScope(conversationId: string) {
    const bot = botFor(conversationId);
    return (appId: string) => !bot || bot.appIds.includes(appId);
  }

  function allowedApp(conversationId: string, appId: string) {
    if (!appScope(conversationId)(appId))
      throw new HTTPException(403, { message: "This app is outside the bot's scope." });
    return integration(appId);
  }

  /** What the agent is given at each model step, recorded with the run. `step` names it, for the agent's requests and tool calls. */
  function agentContext(sessionId: string) {
    const run = store.activeSessionRun(sessionId);
    if (!run) return null;
    const bot = botFor(run.conversationId);
    const inScope = appScope(run.conversationId);
    const registered = apps().filter((entry) => inScope(entry.id));
    // Both or neither: a step without what it was given, or the other way round, would say something untrue.
    const { step, guidance, projects, memories } = store.transaction(() => {
      const step = store.steps.begin(run.id, store.memory.position());
      return { step, ...store.memory.context(step) };
    });
    const view = run.navigationSurface ? undefined : run.context;
    const currentApp = currentAppContext(run);
    return {
      step: stepName(step),
      guidance,
      conversationId: run.conversationId,
      bot: bot ?? null,
      ...projects,
      responseStyle: run.responseStyle,
      allowedApps: registered
        .map(({ id, name, description, protocolVersion }) => ({ id, name, description, protocolVersion })),
      activeAppInstructions: registered.find((entry) => entry.protocolVersion !== 2 &&
        entry.id === (currentApp?.appId ?? view?.source.appId))?.instructions,
      currentView: view && inScope(view.source.appId)
        ? { ...view, selection: view.selection?.slice(0, 4000) } : undefined,
      currentApp: currentApp && inScope(currentApp.appId) ? currentApp : undefined,
      ...memories,
      checkpoint: store.checkpoint(run.conversationId),
      forwardedConversations: store.forwards(run.conversationId).flatMap((forward) => {
        const messages = forward.messageIds.flatMap((id) => store.historyMessage(run, forward.sourceConversationId, id) ?? []);
        // Its messages may be in other projects than this question. The title repeats the first, and the note goes with the last.
        if (!messages.length) return [];
        return {
          sourceConversationId: forward.sourceConversationId,
          title: messages[0].id === forward.messageIds[0] ? forward.sourceTitle : undefined,
          handoff: messages.at(-1)!.id === forward.messageIds.at(-1) ? forward.note : undefined,
          messageCount: messages.length,
          excerpts: [...new Set([...messages.slice(0, 2), ...messages.slice(-2)])]
            .map(({ id, role, text }) => ({ id, role, text: text.slice(0, 1000) })),
        };
      }),
    };
  }

  async function readReport(
    appId: string,
    resourceId: string,
    revision?: string,
  ) {
    if (revision) {
      const report = store.report(appId, resourceId, revision);
      if (report) return report;
    }
    const adapter = integration(appId);
    if (!adapter.read) throw new HTTPException(400, { message: "This app does not publish saved reports." });
    const report = await adapter.read(resourceId, revision);
    if (revision && report.source.revision !== revision)
      throw new HTTPException(409, {
        message:
          "This report version is no longer available. Open the report again.",
      });
    store.saveReport(report);
    return report;
  }

  async function awaitCommand(id: string) {
    for (let attempt = 0; attempt < 50; attempt++) {
      if (runs.stopping || store.command(id)?.status !== "pending") break;
      await delay(100);
    }
    return store.command(id);
  }

  type ToolContext = { run: SavedRun; input: Record<string, unknown>; toolId: string; signal?: AbortSignal };
  type ToolHandler = (context: ToolContext) => unknown;

  function appTool(handler: (context: ToolContext & { appId: string; adapter: AppIntegration }) => unknown): ToolHandler {
    return (context) => {
      const appId = textField(context.input.appId, "appId");
      const adapter = allowedApp(context.run.conversationId, appId);
      return handler({ ...context, appId, adapter });
    };
  }

  const handlers: Record<Exclude<ToolName, MemoryToolName>, ToolHandler> = {
    history_search({ run, input }) {
      return store.searchHistory(run, textField(input.query, "query"))
        .slice(0, 12).map(({ message, ...match }) => ({ ...match, messageId: message.id, role: message.role, createdAt: message.createdAt }));
    },
    history_read({ run, input }) {
      const targetId = textField(input.conversationId, "conversationId");
      if (typeof input.messageId === "string") {
        const message = store.historyMessage(run, targetId, input.messageId);
        if (!message) throw new Error("Message is unavailable in this conversation's scope.");
        const start = Math.max(0, Math.trunc(Number(input.textOffset)) || 0);
        return { ...message, text: message.text.slice(start, start + 8000),
          ...(message.text.length > start + 8000 ? { nextTextOffset: start + 8000 } : {}) };
      } else {
        const page = store.readHistory(run, targetId, Number(input.offset) || 0, Math.min(10, Number(input.limit) || 10));
        return { ...page, messages: page.messages.map((message) => ({ ...message, text: message.text.slice(0, 2000),
          ...(message.text.length > 2000 ? { nextTextOffset: 2000 } : {}) })) };
      }
    },
    answer_wrong({ run, input }) {
      const { messages } = store.chat(run.conversationId)!;
      const question = messages.findLastIndex((message) => message.role === "user");
      const answers = messages.slice(0, question).filter((message) => message.role === "assistant");
      if (!answers.length) throw new Error("There is no earlier answer in this conversation.");
      const words = String(input.answer ?? "").trim(), meant = words ? quoting(words, answers, (message) => message.text) : answers;
      if (!meant) throw new Error("More than one of your answers has those words. Copy a longer part of the one you mean.");
      if (!meant.length) throw new Error("answer must be copied exactly from your answer that was wrong.");
      const messageId = meant.at(-1)!.id;
      store.evaluation.flag(run.conversationId, messageId, "agent", textField(input.note, "note").slice(0, 1000));
      return { messageId, by: "agent" };
    },
    checkpoint_save({ run, input }) {
      return store.saveCheckpoint(run.conversationId, textField(input.content, "content").slice(0, 4000));
    },
    app_screen({ run, signal }) {
      if (!supportsImageInput(provider.mode, provider.model)) throw new Error("The active model cannot view images.");
      const original = run.appContext?.appId ?? run.context?.source.appId;
      const token = run.appContext?.viewToken ?? run.context?.viewToken;
      if (!original || !token) throw new Error("No app view was shared with this question.");
      const appId = run.navigationSurface?.appId ?? original;
      allowedApp(run.conversationId, appId);
      if (!readScreen) throw new Error("Screen capture is unavailable.");
      return readScreen(run.tabId, appId, run.navigationViewToken ?? token, signal);
    },
    app_discover: appTool(({ adapter, signal }) => {
      if (!adapter.discover) throw new Error("This app uses Relay v1 tools.");
      return adapter.discover(signal);
    }),
    app_call: appTool(({ run, input, adapter, signal, toolId }) => {
      if (!adapter.call) throw new Error("This app does not publish operations.");
      if (!jsonObject(input.arguments)) throw new Error("arguments must be a JSON object.");
      const args = withRelayFiles(store, run.conversationId, input.arguments) as Record<string, unknown>;
      return adapter.call(textField(input.operation, "operation"), args, {
        signal, onProgress: (progress) => store.recordProgress(toolId, progress),
      });
    }),
    app_present: appTool(async ({ run, input, appId, adapter }) => {
      if (!adapter.open) throw new Error("This app uses Relay v1 navigation.");
      const intent = viewIntent(input.intent, appId);
      const current = currentAppContext(run);
      adapter.validatePresentation?.(intent, current?.appId === appId ? current.surface : undefined);
      if (!runs.live(run.id)) throw new Error("The request is no longer running.");
      return awaitCommand(store.createPresentation(run, appId, intent).id);
    }),
    app_search: appTool(({ input, adapter }) => {
      if (!adapter.search) throw new Error("This app does not publish v1 search.");
      return adapter.search(
        typeof input.query === "string" ? input.query : "",
      );
    }),
    app_read: appTool(async ({ input, appId }) => {
      return publicReport(
        await readReport(
          appId,
          textField(input.resourceId, "resourceId"),
          typeof input.revision === "string" ? input.revision : undefined,
        ),
      );
    }),
    app_navigate: appTool(async ({ run, input, appId }) => {
      const report = await readReport(
        appId,
        textField(input.resourceId, "resourceId"),
        textField(input.revision, "revision"),
      );
      const sectionId =
        typeof input.sectionId === "string"
          ? input.sectionId
          : (report.sections.find((section) => section.id === "content")
              ?.id ?? report.sections[0]?.id);
      if (!runs.live(run.id)) throw new Error("The request is no longer running.");
      if (!report.sections.some((section) => section.id === sectionId))
        throw new Error(
          "The requested section does not exist in this report snapshot.",
        );
      if (input.highlightIds !== undefined &&
        (!Array.isArray(input.highlightIds) || input.highlightIds.some((id) =>
          typeof id !== "string" || !report.sections.some((section) => section.id === id))))
        throw new Error("A requested highlight does not exist in this report snapshot.");
      const command = store.createCommand(
        run,
        report.source,
        sectionId!,
        input.viewState as ViewState | undefined,
        input.highlightIds as string[] | undefined,
      );
      return awaitCommand(command.id);
    }),
  };

  async function toolHandler(
    sessionId: string,
    name: string,
    raw: unknown,
    from: ToolCaller = {},
  ): Promise<unknown> {
    const run = store.activeSessionRun(sessionId);
    if (!run) throw new Error("No active Relay request for this session.");
    const input = raw as Record<string, unknown>;
    const memoryTool = Object.hasOwn(memoryTools, name) ? name as MemoryToolName : undefined;
    const keeps = memoryTool && memoryTools[memoryTool].keeps;
    const caller = from.step === undefined ? undefined : stepNamed(from.step);
    // A late call of an earlier run is of no step of this one.
    const step = caller?.runId === run.id ? caller.step : undefined;
    if (step !== undefined && from.messageId) store.steps.wrote({ runId: run.id, step }, from.messageId);
    // An answer's words are kept once, in the chat, and a note with its mark, where forgetting reaches them.
    const tool = store.startTool(run.id, name, keeps?.input ? keeps.input(input) : name === "answer_wrong" ? {} : input, step);
    let output: unknown;
    const signal = runs.signal(run.id);
    try {
      if (!runs.live(run.id)) throw new Error("The request was cancelled.");
      if (memoryTool) output = store.memory.call({ runId: run.id, step: step ?? null, toolId: tool.id }, memoryTool, input);
      else if (!Object.hasOwn(handlers, name)) throw new Error("Tool is not enabled.");
      else output = await handlers[name as keyof typeof handlers]({ run, input, toolId: tool.id, signal });
    } catch (error) {
      output = {
        error: error instanceof Error ? error.message : "App operation failed.",
        ...(error instanceof AppRequestError ? { kind: error.kind } : {}),
      };
    }
    if (name !== "app_call") {
      store.finishTool(tool.id, name === "app_screen" ? operationToolResult(output).output
        : keeps?.output ? keeps.output(output as object) : output);
      return output;
    }
    // A kept file stays in the conversation; the model gets only its relayFile id.
    const { file, ...result } = output as OperationResult & { file?: ResultFile; relayFile?: string };
    const kept = keptFile(result, file);
    if (kept) result.relayFile = tool.id;
    store.finishTool(tool.id, operationToolResult(result).output, kept?.file, kept?.shown);
    return result;
  }

  // Only API answers are compressed; /files and the app's own files are sent as they are.
  app.use("/api/*", compress());
  app.use("/api/*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    if (
      c.req.method === "POST" &&
      !c.req.header("content-type")?.startsWith("application/json")
    ) {
      throw new HTTPException(415, { message: "Send JSON." });
    }
    await next();
  });

  app.onError((error, c) => {
    if (error instanceof AppRequestError)
      return c.json({ error: error.message }, error.status);
    if (error instanceof HTTPException)
      return c.json({ error: error.message }, error.status);
    if (error instanceof MemoryError)
      return c.json({ error: error.message }, ({ invalid: 400, missing: 404, conflict: 409 } as const)[error.kind]);
    if (error instanceof SyntaxError)
      return c.json({ error: "Invalid JSON." }, 400);
    return c.json({ error: error.message || "Request failed." }, 502);
  });

  app.get("/api/config", (c) =>
    c.json({
      provider: {...provider, supportsImageInput: supportsImageInput(provider.mode, provider.model), effortChoices: effortChoices(provider.mode, provider.model), supportsReasoningEffort: supportsReasoningEffort(provider.mode, provider.model)},
      apps: apps().map(({ id, name, description, resourceId, protocolVersion, capabilities, reportHandler, integration }) => ({
        id,
        name,
        description,
        resourceId,
        protocolVersion,
        capabilities, reportHandler,
        // An app without a view, such as Files, has no tab of its own to open.
        hasView: Boolean(integration.open || integration.view),
      })),
    }),
  );
  app.get("/api/conversations", (c) => c.json(store.conversations(c.req.query("q"))));
  // URL kept: installed Flutter updaters call it before restarting.
  app.get("/api/desktop/busy", (c) => {
    const deviceId = c.req.query("deviceId"), tabId = c.req.query("tabId");
    if (!deviceId || !tabId) throw new HTTPException(400, {message: "Provide the desktop device and tab."});
    const busy = changingProvider || store.conversations().some((conversation) => {
      const run = store.activeRun(conversation.id);
      return run?.deviceId === deviceId && run.tabId === tabId;
    });
    return c.json({busy});
  });
  app.get("/api/trash", (c) => c.json(store.trash()));

  function botInput(body: Record<string, unknown>): BotInput {
    const registered = apps();
    if (!Array.isArray(body.appIds) || body.appIds.some((id) => typeof id !== "string" || !registered.some((entry) => entry.id === id)))
      throw new HTTPException(400, { message: "Choose registered apps for this bot." });
    return {
      name: textField(body.name, "Name").trim().slice(0, 80),
      objective: textField(body.objective, "Objective").trim().slice(0, 4000),
      scope: typeof body.scope === "string" ? body.scope.trim().slice(0, 4000) : "",
      appIds: [...new Set(body.appIds as string[])],
    };
  }
  app.get("/api/bots", (c) => c.json(store.bots()));
  app.post("/api/bots", async (c) => c.json(store.saveBot(botInput(await c.req.json())), 201));
  app.post("/api/bots/:id", async (c) => {
    if (!store.bot(c.req.param("id"))) throw new HTTPException(404, { message: "Bot not found." });
    return c.json(store.saveBot(botInput(await c.req.json()), c.req.param("id")));
  });
  app.get("/api/settings/provider", async (c) => {
    if (!providerControls)
      throw new HTTPException(503, {
        message: "Provider settings are unavailable.",
      });
    const mode = c.req.query("mode");
    if (mode && !isProviderMode(mode))
      throw new HTTPException(400, {message: "Choose a supported provider."});
    return c.json(await providerControls.get(mode as ProviderMode | undefined));
  });
  app.post("/api/settings/provider/models", async (c) => {
    if (!providerControls) throw new HTTPException(503, {message: "Provider settings are unavailable."});
    const origin = c.req.header("origin");
    if (origin && origin !== new URL(c.req.url).origin)
      throw new HTTPException(403, {message: "Open settings from Relay to load models."});
    const input = await c.req.json<ProviderModelRequest>();
    if (!input || !isProviderMode(input.mode))
      throw new HTTPException(400, {message: "Choose a supported provider."});
    c.header("Cache-Control", "no-store");
    const models = await providerControls.models(input, c.req.raw.signal);
    return c.json({models: models.map(model => ({...model,
      ...(supportsReasoningEffort(input.mode, model.id) ? {effortChoices: effortChoices(input.mode, model.id)} : {}),
      supportsReasoningEffort: supportsReasoningEffort(input.mode, model.id)}))});
  });
  app.post("/api/settings/provider", async (c) => {
    if (!providerControls)
      throw new HTTPException(503, {
        message: "Provider settings are unavailable.",
      });
    const origin = c.req.header("origin");
    if (origin && origin !== new URL(c.req.url).origin)
      throw new HTTPException(403, {
        message: "Open settings from Relay to change the provider.",
      });
    const input = await c.req.json<ProviderUpdate>();
    if (runs.stopping)
      throw new HTTPException(503, { message: "Relay is stopping." });
    if (changingProvider || !runs.idle || trashCleanup)
      throw new HTTPException(409, {
        message:
          "Wait for current replies or settings changes to finish, then save again.",
      });
    changingProvider = true;
    try {
      const settings = await providerControls.update(input);
      Object.assign(provider, {
        mode: settings.mode,
        model: shownModel(settings.mode, settings.model),
      });
      return c.json(settings);
    } finally {
      changingProvider = false;
    }
  });

  app.post("/api/conversations", async (c) => {
    const body = await c.req.json();
    if (changingProvider)
      throw new HTTPException(409, {
        message: "Provider settings are being applied. Try again in a moment.",
      });
    const title =
      typeof body.title === "string" && body.title.trim()
        ? body.title.trim().slice(0, 100)
        : "New conversation";
    if (body.botId && !store.bot(body.botId)) throw new HTTPException(404, { message: "Bot not found." });
    if (body.projectId) knownProject(body.projectId);
    const effort = body.reasoningEffort === undefined ? null : reasoningEffort(body.reasoningEffort);
    return c.json(
      store.createConversation(title, await harness.createSession(title), body.botId || null, effort, body.projectId || null),
      201,
    );
  });

  app.post("/api/conversations/:id/forward", async (c) => {
    const sourceId = c.req.param("id");
    const source = store.snapshot(sourceId);
    if (!source) throw new HTTPException(404, { message: "Conversation not found." });
    const body = await c.req.json();
    const bot = store.bot(textField(body.botId, "Bot"));
    if (!bot) throw new HTTPException(404, { message: "Bot not found." });
    if (changingProvider || store.activeRun(sourceId)) throw new HTTPException(409, { message: "Wait for the current reply or settings change before forwarding." });
    const title = `${source.conversation.title.slice(0, 65)} → ${bot.name.slice(0, 25)}`;
    // A forward stays in its project, so what it hands over stays readable there and nowhere else.
    const target = store.createConversation(title, await harness.createSession(title), bot.id, null, source.conversation.projectId);
    store.addForward(sourceId, target.id, typeof body.note === "string" ? body.note.trim().slice(0, 4000) : "");
    return c.json(target, 201);
  });

  // An unchanged conversation answers 304.
  app.get("/api/conversations/:id", etag(), (c) => {
    const snapshot = store.snapshot(c.req.param("id"));
    if (!snapshot)
      throw new HTTPException(404, { message: "Conversation not found." });
    return c.json(snapshot);
  });

  app.get("/api/conversations/:id/messages/:messageId/capture", (c) => {
    const png = store.capture(c.req.param("id"), c.req.param("messageId"));
    if (!png) throw new HTTPException(404, { message: "Screenshot not found." });
    return c.body(png, 200, { "Content-Type": "image/png" });
  });

  app.get("/api/conversations/:id/tools/:toolId/file", (c) => {
    const file = store.toolFile(c.req.param("id"), c.req.param("toolId"));
    if (!file) throw new HTTPException(404, { message: "File not found." });
    return c.body(file.bytes as Uint8Array<ArrayBuffer>, 200, { "Content-Type": file.mimeType, "X-Content-Type-Options": "nosniff" });
  });

  app.delete("/api/conversations/:id", (c) => {
    if (!store.trashConversation(c.req.param("id")))
      throw new HTTPException(409, { message: "Stop or finish the current reply before moving the conversation to Trash." });
    return c.json({ trashed: true });
  });

  app.post("/api/conversations/:id/restore", (c) => {
    const conversation = store.restoreConversation(c.req.param("id"));
    if (!conversation) throw new HTTPException(410, { message: "This conversation's restore period has ended." });
    return c.json(conversation);
  });

  app.post("/api/conversations/:id/settings", async (c) => {
    const id = c.req.param("id");
    const body = await c.req.json();
    if (!store.conversation(id)) throw new HTTPException(404, { message: "Conversation not found." });
    const effort = reasoningEffort(body?.reasoningEffort);
    if (changingProvider || store.activeRun(id))
      throw new HTTPException(409, { message: "Wait for the current reply or settings change to finish." });
    return c.json(store.setReasoningEffort(id, effort));
  });

  app.post("/api/conversations/:id/messages", async (c) => {
    const id = c.req.param("id");
    const body = await c.req.json();
    if (!store.sessionId(id) || !store.conversation(id))
      throw new HTTPException(404, { message: "Conversation not found." });
    if (runs.stopping)
      throw new HTTPException(503, { message: "Relay is stopping." });
    if (changingProvider)
      throw new HTTPException(409, {
        message: "Provider settings are being applied. Try again in a moment.",
      });
    const text = textField(body.text, "Message").trim();
    if (body.responseStyle !== undefined && !["standard", "quick", "detailed"].includes(body.responseStyle))
      throw new HTTPException(400, { message: "Choose a supported response style." });
    const deviceId = textField(body.deviceId, "deviceId");
    const tabId = textField(body.tabId, "tabId");
    const context = body.context as ViewContext | undefined;
    const appContext = body.appContext as AppContext | undefined;
    let image: string | undefined;
    if (body.capture !== undefined) {
      if (!supportsImageInput(provider.mode, provider.model))
        throw new HTTPException(400, {message: "This model takes no pictures. Choose deepseek-flash, Claude or OpenAI to send a screenshot."});
      const capture = body.capture;
      if (!jsonObject(capture)) throw new HTTPException(400, {message: "Invalid screenshot."});
      allowedApp(id, textField(capture.appId, "Screenshot app"));
      if (typeof capture.png !== "string" || capture.png.length > 8 * 1024 * 1024 ||
          !capture.png.startsWith("iVBORw0KGgo") || !/^[A-Za-z0-9+/]+={0,2}$/.test(capture.png))
        throw new HTTPException(400, {message: "Use a smaller PNG screenshot."});
      image = capture.png;
    }
    if (appContext) {
      allowedApp(id, textField(appContext.appId, "appId"));
      if (appContext.viewToken !== undefined)
        textField(appContext.viewToken, "viewToken");
      if (appContext.surface !== undefined) surfaceContext(appContext.surface, appContext.appId);
    }
    if (context) {
      textField(context.viewToken, "viewToken");
      if (
        !context.source ||
        !store.report(
          context.source.appId,
          context.source.resourceId,
          context.source.revision,
        )
      ) {
        throw new HTTPException(400, {
          message: "Open a saved report before using it as context.",
        });
      }
      allowedApp(id, context.source.appId);
    }
    if (store.activeRun(id))
      throw new HTTPException(409, {
        message: "Wait for the current reply or cancel it first.",
      });
    return c.json(runs.start(id, { text, deviceId, tabId, context, appContext, image, responseStyle: body.responseStyle }), 202);
  });

  app.put("/api/conversations/:id/project", async (c) => {
    const id = c.req.param("id"), { projectId } = await c.req.json() as Record<string, unknown>;
    if (!store.conversation(id)) throw new HTTPException(404, { message: "Conversation not found." });
    if (projectId !== null) knownProject(String(projectId));
    if (store.activeRun(id)) throw new HTTPException(409, { message: "Wait for the current reply before changing the project." });
    store.memory.placeChat(id, projectId as string | null);
    return c.json(store.conversation(id));
  });

  // "Wrong project" on a reply.
  app.put("/api/runs/:id/project", async (c) => {
    const run = store.run(c.req.param("id")), { projectId } = await c.req.json() as Record<string, unknown>;
    if (!run?.messageId) throw new HTTPException(404, { message: "Reply not found." });
    if (runs.busy(run.id) || changingProvider) throw new HTTPException(409, { message: "Wait for the current reply or settings change before changing the project." });
    for (const id of store.memory.correct(run.id, projectId === null ? null : textField(projectId, "projectId"))) runs.recheck(id);
    return c.json(store.run(run.id));
  });

  app.post("/api/runs/:id/cancel", async (c) => {
    const run = store.run(c.req.param("id"));
    if (!run) throw new HTTPException(404, { message: "Run not found." });
    await runs.cancel(run.id);
    return c.json(store.run(run.id));
  });

  app.post("/api/commands/:id/ack", async (c) => {
    const command = store.command(c.req.param("id"));
    if (!command)
      throw new HTTPException(404, { message: "View command not found." });
    const body = await c.req.json();
    if (body.deviceId !== command.deviceId || body.tabId !== command.tabId) {
      throw new HTTPException(403, {
        message: "This view command belongs to another browser tab.",
      });
    }
    if (!["applied", "stale", "failed"].includes(body.status))
      throw new HTTPException(400, { message: "Invalid navigation result." });
    if (body.viewToken !== undefined) textField(body.viewToken, "viewToken");
    const context = command.kind === "present" && body.context !== undefined
      ? surfaceContext(body.context, command.appId) : undefined;
    if (command.kind === "present" && body.status === "applied" && (!context || !body.viewToken))
      throw new HTTPException(400, { message: "Applied presentation requires resulting context and viewToken." });
    return c.json(
      store.acknowledge(
        command.id,
        body.status,
        typeof body.error === "string" ? body.error : undefined,
        body.viewToken,
        context,
      ),
    );
  });

  app.get("/api/apps/:id/search", async (c) => {
    const adapter = integration(c.req.param("id"));
    if (!adapter.search) throw new HTTPException(400, { message: "This app does not publish v1 search." });
    return c.json(await adapter.search(c.req.query("q") ?? ""));
  });
  app.get("/api/apps/:id/read", async (c) =>
    c.json(
      publicReport(
        await readReport(
          c.req.param("id"),
          textField(c.req.query("resourceId"), "resourceId"),
        ),
      ),
    ),
  );
  app.get("/api/apps/:id/report", async (c) =>
    c.json(
      publicReport(
        await readReport(
          c.req.param("id"),
          textField(c.req.query("resourceId"), "resourceId"),
          textField(c.req.query("revision"), "revision"),
        ),
      ),
    ),
  );
  // The bytes pass through Relay, so a client never fetches from an address a
  // manifest names. Read from the app each time, as its manifest is.
  app.get("/api/apps/:id/icon", async (c) => {
    const icon = await integration(c.req.param("id")).icon?.();
    if (!icon) throw new HTTPException(404, { message: "This app has no icon." });
    return c.body(new Uint8Array(icon), 200, { "Content-Type": "image/png", "X-Content-Type-Options": "nosniff" });
  });
  app.get("/api/apps/:id/view", async (c) => {
    const id = c.req.param("id");
    const adapter = integration(id);
    const token = textField(c.req.query("token"), "token");
    if (!c.req.query("resourceId") && !c.req.query("revision") && adapter.open)
      return c.json(await adapter.open(token, textField(c.req.query("parentOrigin"), "parentOrigin")));
    const resourceId = textField(c.req.query("resourceId"), "resourceId");
    const revision = textField(c.req.query("revision"), "revision");
    if (!adapter.view) throw new HTTPException(400, { message: "This app does not publish a saved view." });
    const report = await readReport(id, resourceId, revision);
    return c.json(await adapter.view(report, token, textField(c.req.query("parentOrigin"), "parentOrigin")));
  });

  return {
    app,
    purgeTrash,
    toolHandler,
    agentContext,
    /** Whether no reply and no check after one is under way. */
    idle: () => runs.idle,
    setHarness(value: AgentHarness) {
      harness = value;
    },
    async close() {
      await runs.close();
      await Promise.allSettled([trashCleanup]);
    },
  };
}
