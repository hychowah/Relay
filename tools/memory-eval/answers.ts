// The paired answers of a study: which model gets which question, in what order,
// and the asking itself. A question keeps its model over its three answers, which
// differ in the sources alone.
import { randomInt, randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { arms, type PlaceState, type Plan, type Study, type StudyModels, type StudyRun } from "../../server/evaluation/index.ts";
import { refuse } from "../../server/provider-connection.ts";
import { supportsImageInput } from "../../shared/provider.ts";
import { askBare } from "./bare-model.ts";
import { delivered } from "./delivered.ts";
import { Refused } from "./refused.ts";

/** So many at once. */
const lanes = 4;
/** An answer that takes longer is given up. After five minutes without a word the agent program would ask a second time. */
const longestMs = 5 * 60_000;

export function shuffled<T>(list: T[]): T[] {
  const all = [...list];
  for (let index = all.length - 1; index > 0; index--) {
    const other = randomInt(index + 1);
    [all[index], all[other]] = [all[other], all[index]];
  }
  return all;
}

/** What a plan says of a model that the command names. */
export function modelNamed(name: string, { paid, free }: StudyModels): Plan["models"][string] {
  const scripted = Object.hasOwn(free, name), provider = scripted ? free[name].provider : paid.providerOf(name);
  if (!provider) throw new Refused("One of these models is not known. The paid models and their prices are in server/provider-budget.ts, the scripted ones in tests/fixtures/memory-eval/handbook-models.ts.");
  return { provider, ...scripted ? { free: true } : {} };
}

/** The questions whose verified material or captured evidence has pictures. */
function pictured(study: Study): Set<string> {
  const taken = study.captured()!.questions.flatMap((one) => one.state !== "unavailable" && one.evidence.pictures.length ? [one.id] : []);
  return new Set([...taken, ...study.frozen()!.questions.flatMap(({ id, verified }) => verified.pictures.length ? [id] : [])]);
}

/** Plans a run from `<model>=<questions>` for each model. The questions with pictures go first, to the models that take pictures. */
export function planAnswers(study: Study, wanted: string[], known: StudyModels): StudyRun {
  const { questions } = study.frozen()!, withPictures = [...pictured(study)];
  const models: Plan["models"] = {}, room = new Map<string, number>();
  for (const one of wanted) {
    const [, model, count] = /^([^=]+)=([1-9]\d*)$/.exec(one) ?? [];
    if (!model || room.has(model)) throw new Refused("Name each model once, as <model>=<questions>, such as deepseek-flash=15.");
    models[model] = modelNamed(model, known);
    room.set(model, Number(count));
  }
  const total = [...room.values()].reduce((sum, count) => sum + count, 0);
  if (total !== questions.length) throw new Refused(`These models get ${total} questions, and the study has ${questions.length}. The numbers must add up to that.`);

  const seeing = [...room.keys()].filter((model) => supportsImageInput(models[model].provider)), places = seeing.reduce((sum, model) => sum + room.get(model)!, 0);
  if (places < withPictures.length) throw new Refused(`Questions with pictures: ${withPictures.length}. The models here that take pictures get only ${places}, and DeepSeek takes none. Give the others more questions.`);
  const chosen = new Map<string, string>(), give = (question: string, model: string) => { chosen.set(question, model); room.set(model, room.get(model)! - 1); };
  // In turn to the one with the most room, so that each keeps its share of the rest.
  for (const id of shuffled(withPictures)) give(id, seeing.reduce((most, model) => room.get(model)! > room.get(most)! ? model : most));
  const rest = shuffled([...room].flatMap(([model, count]) => Array<string>(count).fill(model)));
  for (const { id } of questions) if (!chosen.has(id)) give(id, rest.pop()!);
  return study.plan(models, shuffled(questions.flatMap(({ id }) => arms.map((arm) => ({ question: id, arm, model: chosen.get(id)! })))));
}

/** What a plan gives to each model, and how many of the questions have pictures. */
export function shares(study: Study, { plan }: StudyRun): Array<{ model: string; questions: number; pictured: number }> {
  const withPictures = pictured(study);
  return Object.keys(plan.models).map((model) => {
    const own = plan.places.filter((place) => place.model === model && place.arm === "A").map(({ question }) => question);
    return { model, questions: own.length, pictured: own.filter((id) => withPictures.has(id)).length };
  });
}

/** Asks for every answer of a run that has no state yet, until all have a state or the run may not go on. */
export async function answerAll(study: Study, run: StudyRun, models: StudyModels, longest = longestMs): Promise<void> {
  const { source, questions } = study.frozen()!, folder = join(tmpdir(), `relay-answers-${randomUUID()}`), before = run.outcomes(), order = new Map(questions.map(({ id }, index) => [id, index % lanes]));
  let ended = false;
  /** One answer. Afterwards its place has a state, unless nothing was sent. */
  async function ask(place: Plan["places"][number], lane: number) {
    const { prompt, pictures, evidence } = run.given(place), way = run.connect(models, place.id), signal = AbortSignal.timeout(longest);
    let sent = "", state: PlaceState, text: string | undefined;
    try {
      const got = await askBare({ provider: run.plan.models[place.model].provider, model: place.model, folder: `${folder}-${lane}`, connection: { async send(mode, path, request) {
        sent ||= Buffer.from(request.body!).toString();
        // Without a hint to try again, since nothing is asked twice.
        return await way.send(mode as Parameters<typeof way.send>[0], path, request as Parameters<typeof way.send>[2]) ?? refuse("The study sends nothing more for this answer.");
      } } }, prompt, pictures, signal);
      text = got.text.trim();
      state = got.cut ? "cut short" : text ? "answered" : "no text";
    } catch {
      state = signal.aborted ? "timed out" : "failed";
    }
    run.finish(place.id, { state, ...text ? { text } : {}, ...sent && evidence ? { delivered: delivered(sent, evidence, pictures, source.search.ranked) } : {} });
    // Not allowed, not reached or turned away: the next would fare the same.
    if (run.outcomes().get(place.id)!.state === "not run" || run.halted()) ended = true;
  }
  // The agent tells the model the path of its folder. A question keeps its lane, so that its answers have the same one.
  await Promise.all(Array.from({ length: lanes }, async (_, lane) => {
    for (const place of run.plan.places) if (!ended && order.get(place.question) === lane && before.get(place.id)!.state === "not run") await ask(place, lane);
  }));
}
