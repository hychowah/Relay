// An invented app with invented handbooks of a winch, for the study beside it
// in handbook-study/: a figure, a doubtful item, questions that it cannot
// answer, an edition that was withdrawn and notes of its reader. Started by
// itself it serves the example in docs/development.md, "Test whether an app's
// evidence helps".
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { Hono } from "hono";

interface Entry { entry: string; sheet: number; sort: "text" | "table" | "drawing"; text: string; unsure?: string }

export const handbookStudy = fileURLToPath(new URL("./handbook-study", import.meta.url));

/** A test may change `editions`, which holds everything the app knows. */
export function handbook() {
  const editions: Array<{ edition: string; title: string; ready: boolean; entries: Entry[] }> = [
    { edition: "tessel-2", title: "Tessel winch handbook, 2nd edition", ready: true, entries: [
      { entry: "load", sheet: 12, sort: "text", text: "The Tessel T3 winch lifts at most 240 kg on the first rope layer, at 20 °C and with a steel rope." },
      { entry: "layers", sheet: 13, sort: "table", text: "Highest load of the T3 by rope layer: layer 1, 240 kg; layer 2, 205 kg; layer 3, 180 kg. See the note below the table for a fibre rope." },
      { entry: "drum", sheet: 14, sort: "drawing", text: "Figure 4: drum of the T3 with its width and diameter." },
      { entry: "torque", sheet: 15, sort: "text", text: "Drum torque is the rope force times the mean rope radius. On the first layer of the T3 the mean rope radius is 40 mm." },
      { entry: "brake", sheet: 16, sort: "text", text: "The brake of the T3 holds 1.5 times the highest load.", unsure: "The factor was hard to read." },
    ] },
    { edition: "tessel-1", title: "Tessel winch handbook, 1st edition", ready: true, entries: [
      { entry: "load", sheet: 9, sort: "text", text: "The Tessel T3 winch lifts at most 220 kg on the first rope layer." },
    ] },
    { edition: "marlow-1", title: "Marlow crane handbook", ready: false, entries: [] },
  ];
  const words = (text: string) => [...new Set(text.toLowerCase().match(/[a-z0-9]{4,}/g))];
  const picture = readFileSync(resolve(handbookStudy, "drum.png")).toString("base64");
  const operations: Record<string, { description: string; takes: string[]; answer(given: Record<string, unknown>): object }> = {
    "handbook.editions": { description: "List the editions. Only those that are ready can be searched.", takes: [],
      answer: () => ({ data: { editions: editions.map(({ entries, ...edition }) => ({ ...edition, entries: entries.length })) } }) },
    "handbook.find": { description: "Find the entries that share the most words with a question, best first.", takes: ["text"], answer({ text }) {
      const asked = words(String(text));
      const found = editions.filter(({ ready }) => ready).flatMap(({ edition, title, entries }) => entries.map((entry) => ({ edition, title, parts: [entry], shared: words(entry.text).filter((word) => asked.includes(word)).length })));
      // One shared word, such as "winch", says nothing.
      return { data: { results: found.filter(({ shared }) => shared > 1).sort((a, b) => b.shared - a.shared).slice(0, 4).map(({ shared: _, ...result }) => result) } };
    } },
    "handbook.sheet": { description: "See an entry with a drawing as it is printed.", takes: ["edition", "entry"],
      answer: ({ edition, entry }) => ({ data: { edition, entry }, image: { mimeType: "image/png", base64: picture } }) },
    "handbook.notes": { description: "Read the notes that the user wrote beside the entries.", takes: [],
      answer: () => ({ data: { notes: [{ edition: "tessel-2", sheet: 16, text: "Ask Tessel about the brake." }] } }) },
  };
  const app = new Hono();
  app.get("/_relay/manifest", (c) => c.json({
    version: 2, id: "handbook", name: "Handbook", description: "Invented handbooks of the Tessel winches: loads, drums and brakes, with tables and drawings.",
    instructions: "Search with handbook.find and name the edition and the sheet.", view: { path: "/_relay/view" },
  }));
  app.get("/_relay/operations", (c) => c.json({ operations: Object.entries(operations).map(([name, { description, takes }]) =>
    ({ name, description, inputSchema: { type: "object", properties: Object.fromEntries(takes.map((one) => [one, { type: "string" }])), required: takes, additionalProperties: false } })) }));
  app.post("/_relay/call", async (c) => {
    const { operation, arguments: given } = await c.req.json();
    return c.body(`${JSON.stringify({ type: "result", result: operations[operation].answer(given) })}\n`, 200, { "Content-Type": "application/x-ndjson" });
  });
  return { app, editions };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { source } = JSON.parse(readFileSync(resolve(handbookStudy, "study.json"), "utf8")), { origin, port } = new URL(source.app.serverUrl);
  serve({ fetch: handbook().app.fetch, hostname: "127.0.0.1", port: Number(port) }, () => console.log(`The invented handbook runs at ${origin}. Ctrl+C ends it.`));
}
