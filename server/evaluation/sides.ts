import type { ManagerDescription } from "../memory/index.ts";
import { fields } from "./checks.ts";
import type { LiveProvider } from "./host.ts";
import { invalid } from "./trial.ts";

/** How a case is tried again. "retrieval": what an answer looked up, on the state of memory that it had. "manager": the messages from the one that decided the matter, from the state before it. */
export type Kind = "retrieval" | "manager";
/** The name of the model that plays back what the original one did. */
export const original = "recorded";

/** One version of memory on trial. */
export interface Side {
  /** As the command was given it. */
  name: string;
  /** The model that answers, by the name that the command knows it by. Only where messages are said again. */
  model?: string;
  /** How often it tries each case. */
  times: number;
  /** The provider of its model, where that is a real one. Relay says so, not the command. */
  provider?: LiveProvider;
  memory: Pick<ManagerDescription, "contract" | "stages" | "rest">;
}

/** Reads a side as the command names it. */
export function readSide(sent: unknown): Side {
  const { name, model, times = 1, memory } = fields(sent), { contract, stages, rest } = fields(memory);
  const isId = (id: unknown) => typeof id === "string" && id.length <= 100;
  if (typeof name !== "string" || name.length > 1000 || model !== undefined && !isId(model) || !Number.isInteger(times) || times < 1 || times > 9 || !Number.isInteger(contract) || !isId(rest) ||
    !Object.entries(fields(stages)).every(([stage, made]) => isId(stage) && (made === null || isId(made?.id) && Number.isInteger(made.contract))))
    throw invalid("A side has a name and the description of its memory.");
  return { name, ...model === undefined ? {} : { model }, times, memory: { contract, rest, stages: Object.fromEntries(Object.entries<{ id: string; contract: number } | null>(stages).map(([stage, made]) => [stage, made && { id: made.id, contract: made.contract }])) } };
}

/** Refuses sides that cannot be compared. `extraction`: the contract of that stage by which this Relay's recordings are played back. */
export function comparable(kind: Kind, sides: Side[], extraction: number): void {
  if (sides.some(({ model }) => (model === undefined) !== (kind === "retrieval"))) throw invalid("A side names a model where messages are said again, and nowhere else.");
  if (new Set(sides.flatMap(({ provider }) => provider ?? [])).size > 1) throw invalid("The models of one comparison must be of one provider, so that one permission says who gets the text.");
  const reading = sides.flatMap(({ model, memory }) => model === original ? [memory.stages.extraction ?? null] : []);
  if (reading.includes(null) || new Set(reading.map((made) => made!.id)).size > 1)
    throw invalid("With the recorded model the sides must have the same stage \"extraction\": what the model saved then came of the instructions in it, so nothing here can show what others would do. Name a model that answers.");
  if (reading.some((made) => made!.contract !== extraction)) throw invalid("The recorded model cannot answer a side whose stage \"extraction\" has another contract than this Relay's: its check after a reply reads another form of answer. Name a model that answers.");
}

/** What is not the same in every side. A stage that one side does not have differs too. */
export function differing(sides: Array<Side["memory"]>): string[] {
  const differ = (of: (side: Side["memory"]) => unknown) => new Set(sides.map((side) => JSON.stringify(of(side) ?? null))).size > 1;
  return [...new Set(sides.flatMap(({ stages }) => Object.keys(stages)))].filter((stage) => differ(({ stages }) => stages[stage]))
    .concat(differ(({ rest }) => rest) ? ["rest"] : [], differ(({ contract }) => contract) ? ["contract"] : []);
}
