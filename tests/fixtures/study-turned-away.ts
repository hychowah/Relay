// The command of a study whose one scripted model is turned away for the whole account.
import { runStudy } from "../../tools/memory-eval/study.ts";
import { paidAt } from "./invented-study.ts";

const connection = { status: async () => ({ hasKey: true, keyStatus: "Made up" }), send: async () => Response.json({ error: "planted" }, { status: 402 }) };
process.exit(await runStudy(process.argv.slice(2), () => ({ ...paidAt(connection), free: { "script-away": { provider: "anthropic", connection } } })));
