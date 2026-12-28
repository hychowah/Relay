// A real model in a replay: a side's own agent, started as Relay starts it. Its
// requests go to an address of this process alone, which hands them on. A side
// runs this from a copy beside its own source.
import { randomBytes } from "node:crypto";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { LiveProvider } from "../../server/evaluation/index.ts";
import type { Model, Turn } from "./again.ts";
import type { SimulatedClock } from "./schedule.ts";

/** One request of the agent to its provider, without its address and its key. */
export interface Request {
  path: string;
  headers: Record<string, string>;
  body: string;
}

/** The whole answer to it. */
export interface Answer {
  status: number;
  type: string;
  body: string;
}

export interface Named {
  provider: LiveProvider;
  model: string;
  effort: string | null;
}

/** Starts the agent. Once it is asked, `failed` tells whether it ever gave no answer, which says nothing of a memory. */
export async function agentModel(clock: SimulatedClock, { provider, model, effort }: Named, send: (request: Request) => Promise<Answer>): Promise<Model & { failed(): boolean }> {
  const { Harness } = await import(join(import.meta.dirname, "server/harness.ts")) as typeof import("../../server/harness.ts");
  const { liveProviders } = await import(join(import.meta.dirname, "shared/provider.ts")) as typeof import("../../shared/provider.ts");
  const { basePath, auth } = liveProviders[provider], token = randomBytes(32).toString("hex"), turns = new Map<string, Turn>();
  const read = async (request: IncomingMessage) => { const parts: Buffer[] = []; for await (const part of request) parts.push(part); return Buffer.concat(parts).toString(); };
  const server = createServer(async (request, response) => {
    const { "content-type": type = "application/json", accept, "anthropic-version": version, "anthropic-beta": beta } = request.headers as Record<string, string | undefined>;
    if (request.headers[auth.header] !== auth.prefix + token) return response.writeHead(403).end();
    const headers = Object.fromEntries(Object.entries({ "content-type": type, accept, "anthropic-version": version, "anthropic-beta": beta }).filter((entry): entry is [string, string] => entry[1] !== undefined));
    const answer = await send({ path: request.url!, headers, body: await read(request) });
    response.writeHead(answer.status, { "content-type": answer.type }).end(answer.body);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const harness = await Harness.start({
    dataDir: join(process.cwd(), "harness"), mode: provider, model, ...effort ? { reasoningEffort: effort as never } : {},
    gateway: { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}${basePath}`, token },
    contextHandler(session) {
      const { step, guidance, workspace } = turns.get(session)!.state();
      return { step: String(step), guidance, ...workspace };
    },
    toolHandler: async (session, name, input) => turns.get(session)!.call(name, input),
  });
  let failed = false;
  const noting = async <T>(work: Promise<T>, meant = () => false) => {
    try { return await clock.hold(work); }
    catch (error) {
      failed ||= !meant();
      throw error;
    }
  };
  return {
    failed: () => failed,
    // The time that the original took to its first step does not count here: this agent takes its own.
    reply: (turn) => noting((async () => {
      const session = await harness.createSession("Relay conversation");
      turns.set(session, turn);
      await harness.prompt(session, turn.text);
      while (true) {
        const { status, error, messages } = await harness.inspect(session, "turn");
        if (status === "error") throw new Error(error);
        if (status === "idle") return { text: messages.filter(({ role }) => role === "assistant").map(({ text }) => text).join("\n") };
        await delay(50);
      }
    })()),
    // Memory itself ends a check that takes too long.
    complete: (_messageId, prompt, signal) => noting(harness.complete(prompt, signal).then((text) => ({ text })), () => signal.aborted),
  };
}
