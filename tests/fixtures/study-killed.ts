// The command of a study that a test kills: it goes on with the first run of
// the study in the folder that it is given, at a made-up provider that never answers.
import { openStudy } from "../../server/evaluation/index.ts";
import { answerAll } from "../../tools/memory-eval/answers.ts";
import { paidAt } from "./invented-study.ts";

const study = openStudy(process.argv[2], () => ({ trees: "made up", uncommitted: false }));
await answerAll(study, study.runs()[0], paidAt({ status: async () => ({ hasKey: true, keyStatus: "Made up" }), send: () => new Promise(() => {}) }));
