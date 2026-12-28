// When things happen in a replay of a user's messages: each is said as long
// after the first as it really was, whether or not the work on those before it
// is over. A side runs this from a copy beside its own source, so it imports
// nothing of Relay's.
import { setImmediate as turn } from "node:timers/promises";

export interface Clock {
  now(): number;
  /** Ends early, with an error, when `signal` aborts. */
  after(ms: number, signal?: AbortSignal): Promise<void>;
}

/**
 * Time that passes only when nothing is left to do but wait: it then goes on
 * to the next moment that something waits for. So hours take no time, and two
 * sides that do the same take the same.
 */
export class SimulatedClock implements Clock {
  private time: number;
  private waiting: Array<{ at: number; end(): void }> = [];
  private held = 0;

  constructor(start: number) {
    this.time = start;
  }

  now = () => this.time;

  after = (ms: number, signal?: AbortSignal) => new Promise<void>((done, fail) => {
    if (signal?.aborted) return fail(signal.reason);
    const leave = () => { this.waiting.splice(this.waiting.indexOf(timer), 1); signal?.removeEventListener("abort", abort); };
    const abort = () => { leave(); fail(signal!.reason); };
    const timer = { at: this.time + Math.max(0, ms), end: () => { leave(); done(); } };
    this.waiting.push(timer);
    signal?.addEventListener("abort", abort);
  });

  /** Work outside, during which this time stands still. */
  async hold<T>(work: Promise<T>): Promise<T> {
    this.held++;
    try { return await work; }
    finally { this.held--; }
  }

  /** Lets the time pass until this work is over. */
  async run<T>(work: Promise<T>): Promise<T> {
    let over = false;
    const end = () => { over = true; };
    work.then(end, end);
    while (!over) {
      // What is ready goes first, with all that follows from it.
      for (let round = 0; round < 5; round++) await turn();
      if (over || this.held) continue;
      const next = this.waiting.reduce<(typeof this.waiting)[number] | undefined>((first, timer) => first && first.at <= timer.at ? first : timer, undefined);
      if (!next) throw new Error("It waits for something that no clock shows.");
      this.time = Math.max(this.time, next.at);
      next.end();
    }
    return work;
  }
}

/**
 * Says each message at its time, `after` milliseconds from `start`. They come in
 * order. Within one chat a message waits until the reply before it is over, as
 * Relay has it. `late`: how long it waited. Ends when all replies are there.
 */
export async function play<E extends { after: number; chatId: string }>(clock: Clock, start: number, events: E[], say: (event: E, late: number) => Promise<void>): Promise<void> {
  const replies = new Map<string, Promise<void>>(), all: Array<Promise<void>> = [];
  for (const event of events) {
    const wait = start + event.after - clock.now();
    if (wait > 0) await clock.after(wait);
    const reply = (replies.get(event.chatId) ?? Promise.resolve()).then(() => say(event, clock.now() - start - event.after));
    replies.set(event.chatId, reply);
    all.push(reply);
  }
  await Promise.all(all);
}
