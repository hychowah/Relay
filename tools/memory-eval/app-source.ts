// Gets the evidence for a study's questions from the app under test, by the
// operations that the study names. What an app calls its operations and fields
// stands in the study alone.
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { type AppState, charactersOf, type EvidenceSource, type Frozen, type Offered, type StudyQuestion, type Taken } from "../../server/evaluation/index.ts";
import { AppRequestError, HttpIntegration } from "../../server/integrations/http.ts";
import type { OperationResult } from "../../shared/types.ts";
import { Refused } from "./refused.ts";

type Fields = Record<string, unknown>;
const isObject = (value: unknown): value is Fields => typeof value === "object" && value !== null && !Array.isArray(value);

/** Every object in an answer that has these values, with the fields of the objects around it. */
function* matching(value: unknown, when: Fields, around: Fields = {}): Generator<Fields> {
  if (Array.isArray(value)) for (const one of value) yield* matching(one, when, around);
  if (!isObject(value)) return;
  const all = { ...around, ...value };
  if (Object.entries(when).every(([name, wanted]) => value[name] === wanted)) yield all;
  for (const one of Object.values(value)) yield* matching(one, when, all);
}

const filled = (given: Fields, from: Fields, name: string): Fields => Object.fromEntries(Object.entries(given).map(([argument, value]) => {
  if (typeof value !== "string" || !value.startsWith("$")) return [argument, value];
  if (from[value.slice(1)] === undefined) throw new Refused(`The app's answer has no field for an argument of source, ${name}. Nothing was kept.`);
  return [argument, from[value.slice(1)]];
}));

const failed = { unavailable: "The app did not answer", protocol: "The app's answer does not follow Relay's app protocol", app: "The app refused" };
/** An error of the app can quote what it was asked, so only its kind is told. */
async function told<T>(about: string, asked: Promise<T>, left = "Nothing was kept."): Promise<T> {
  try { return await asked; }
  catch (error) {
    throw error instanceof AppRequestError ? new Refused(`${failed[error.kind]} when it was asked for ${about}. ${left}`) : error;
  }
}

/** What the app offers an agent now. */
export async function offeredBy({ app }: EvidenceSource): Promise<Offered> {
  const asked = new HttpIntegration(app), [manifest, { operations }] = await told("its operations", Promise.all([asked.manifest(), asked.discover()]), "No further chat was started.");
  return { hash: createHash("sha256").update(JSON.stringify([manifest, operations])).digest("hex"), reads: operations.map(({ name, description }) => ({ name, description })) };
}

async function stateOf(app: HttpIntegration, { revisions }: EvidenceSource): Promise<AppState> {
  const [manifest, { operations }, { data }] = await told("its operations and revisions", Promise.all([app.manifest(), app.discover(), app.call(revisions.operation, revisions.arguments)]));
  const ids = [...matching(data, revisions.when)].map((one) => one[revisions.id]).filter((id) => typeof id === "string");
  return { manifest, operations, revisions: [...new Set(ids)].sort() };
}

async function take(app: HttpIntegration, { search, pictures, budget }: EvidenceSource, revisions: string[], question: StudyQuestion): Promise<Taken> {
  const { id } = question, missing = [...new Set(question.sources.map(({ revision }) => revision))].filter((revision) => !revisions.includes(revision));
  if (missing.length) return { id, state: "unavailable", missing };
  const ask = (operation: string, given: Fields): Promise<OperationResult> => told(`question ${id}`, app.call(operation, given));

  const asked = { operation: search.operation, arguments: filled(search.arguments, { question: question.text }, "search") };
  const { image: _, ...answer } = await ask(asked.operation, asked.arguments), { data } = answer;
  const passages = isObject(data) ? data[search.ranked] : undefined;
  if (!isObject(data) || !Array.isArray(passages)) throw new Refused(`The app's answer to question ${id} has no list in the field that source, search, ranked names. Nothing was kept.`);
  // Whole passages from the top, until the next one does not fit.
  const first = (n: number) => ({ ...data, [search.ranked]: passages.slice(0, n) }), fits = (n: number) => charactersOf(first(n)) <= budget.characters;
  let chosen = 0;
  if (!fits(0)) throw new Refused(`The app's answer to question ${id} is over the budget even without its passages. Nothing was kept.`);
  while (chosen < passages.length && fits(chosen + 1)) chosen++;

  const shown = [...matching(first(chosen), pictures.when)].map((one) => ({ operation: pictures.operation, arguments: filled(pictures.arguments, { ...one, question: question.text }, "pictures") }));
  const wanted = shown.filter((one, index) => shown.findIndex((other) => isDeepStrictEqual(one, other)) === index), got: Buffer[] = [];
  for (const picture of wanted.slice(0, budget.pictures)) {
    const { image } = await ask(picture.operation, picture.arguments);
    if (!image) throw new Refused(`The app gave no picture for question ${id}. Nothing was kept.`);
    got.push(Buffer.from(image.base64, "base64"));
  }
  return {
    id, state: passages.length ? "found" : "missed", search: asked, answer, pictures: wanted.slice(0, budget.pictures),
    leftOut: { passages: passages.length - chosen, pictures: wanted.length - got.length }, evidence: { data: first(chosen), pictures: got },
  };
}

/**
 * Asks the app every question, in the question's own words, and then again. An
 * app that answered something else the second time, or whose revisions or
 * operations changed meanwhile, is refused: its evidence is of no one state.
 */
export async function takeEvidence({ source, questions }: Frozen): Promise<{ app: AppState; taken: Taken[] }> {
  const app = new HttpIntegration(source.app), before = await stateOf(app, source);
  const all = async () => {
    const taken: Taken[] = [];
    for (const question of questions) taken.push(await take(app, source, before.revisions, question));
    return taken;
  };
  const taken = await all(), again = await all();
  if (!isDeepStrictEqual([before, taken], [await stateOf(app, source), again])) throw new Refused("The app's answers or revisions changed while it was asked. Nothing was kept. Run this again.");
  return { app: before, taken };
}
