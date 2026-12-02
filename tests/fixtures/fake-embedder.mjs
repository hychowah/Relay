// A stand-in for embedder/engine.py that speaks its protocol with 3-dimensional
// vectors: a text points along the first of curry, guitar, bank it holds.
// argv: <file it appends "start" to each time it starts> ["fail"].
// Queries named below misbehave on purpose.
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";

const [starts, mode] = process.argv.slice(2);
appendFileSync(starts, "start\n");
const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
if (mode === "fail") {
  send({ failed: "No CUDA GPU is available to the engine." });
  process.exit(1);
}

const topics = ["curry", "guitar", "bank"];
function vector(text, values) {
  if (!values) {
    values = [0, 0, 0];
    values[Math.max(0, topics.findIndex((topic) => text.toLowerCase().includes(topic)))] = 1;
  }
  return Buffer.from(Float32Array.from(values).buffer).toString("base64");
}

send({ ready: { device: "fake device", dimensions: 3, runtime: "fake runtime", memoryMB: 1, loadMs: 2 } });
createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, query, page } = JSON.parse(line);
  if (page) {
    const parts = page.text.split("|").filter((part) => part.trim());
    const inputs = page.title ? [page.title, ...parts] : parts;
    send({ id, vectors: inputs.map((input) => vector(input)), truncated: parts.length > 2 });
  } else if (query === "oom") send({ id, error: "out of memory" });
  else if (query === "short vector") send({ id, vector: vector("", [1, 0]) });
  else if (query === "long vector") send({ id, vector: vector("", [2, 0, 0]) });
  else if (query === "nan vector") send({ id, vector: vector("", [Number.NaN, 0, 0]) });
  else if (query === "stop") process.exit(3);
  else if (query !== "never") send({ id, vector: vector(query) });
});
