// Runs a few public questions through the Browser's web search and page reader,
// live, and prints what each took. Measures finding the evidence, not what a
// model makes of it. See docs/development.md, "Web search check".
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { createBrowser } from "../server/browser.ts";
import { configuredWeb } from "../server/public-web.ts";
import { providerConnection } from "../server/runtime.ts";

// `site` is where a primary source lives; `fact` is found in evidence that answers the question.
const questions = [
  { objective: "Find the manufacturer's rated torque and rated speed for the CubeMars RO100 KV55 Lite. Distinguish it from Standard.",
    queries: ["CubeMars RO100 KV55 Lite specifications", "CubeMars RO100 KV55 轻量版 额定转速"],
    site: /(^|\.)cubemars\.com$/, fact: /lite[\s\S]{0,1500}\b2000\b/i },
  { objective: "Find the CO2 accuracy of the Sensirion SEN66 in the latest datasheet, with its concentration range and the datasheet revision.",
    queries: ["Sensirion SEN66 datasheet CO2 accuracy"],
    site: /(^|\.)sensirion\.com$/, fact: /±\s*\(?\s*\d+\s*ppm/ },
  { objective: "Find the reliability policy of the predefined sensor data QoS profile in ROS 2 Jazzy.",
    queries: ["ROS 2 Jazzy sensor data QoS profile reliability"],
    site: /^docs\.ros\.org$/, fact: /sensor data[\s\S]{0,600}best.?effort/i },
  { objective: "搵香港天文台開放數據 API 文件，九天天氣預報嘅 dataType 代碼",
    queries: ["香港天文台 開放數據 API 九天天氣預報 dataType", "HKO open data API 9-day weather forecast dataType"],
    site: /(^|\.)(hko|weather)\.gov\.hk$/, fact: /\bfnd\b/ },
  { objective: "Find which Node.js release line is Active LTS now, from the Node.js project.",
    queries: ["Node.js release schedule Active LTS"],
    site: /(^|\.)nodejs\.org$|^github\.com$/, fact: /active lts/i },
  { objective: "Find first-hand user reports of WSL 2 localhost forwarding stopping after a service restarts.",
    queries: ["WSL2 localhost forwarding stops working", "wslrelay port hangs after restart"],
    site: /(^|\.)(github|superuser|stackoverflow|reddit)\.com$/, fact: /localhost/i },
];

const mode = process.env.RELAY_WEB_SEARCH ?? "free";
console.log(`Web search mode: ${mode}`);
const browser = createBrowser(configuredWeb(providerConnection(resolve(process.env.RELAY_DATA_DIR ?? "runtime"))));
type Page = { url: string; text: string };
const rows = [];
for (const { objective, queries, site, fact } of questions) {
  const row = { query: queries[0], firstUseful: "none", rank: 0, found: "no", characters: 0, ms: 0, calls: 0, failure: "" };
  const call = async (operation: string, args: Record<string, unknown>) => {
    const started = performance.now();
    row.calls++;
    try {
      const { data } = await browser.app.integration.call!(operation, args, {});
      row.characters += JSON.stringify(data).length;
      return data;
    } catch (error) {
      row.failure = (error as { kind?: string }).kind ?? (error as Error).name;
    } finally { row.ms += Math.round(performance.now() - started); }
  };
  const results = ((await call("browser.search", { objective, queries })) as { results: Page[] } | undefined)?.results ?? [];
  const useful = results.findIndex(({ url }) => site.test(new URL(url).hostname));
  if (useful >= 0) {
    row.firstUseful = results[useful].url; row.rank = useful + 1;
    const official = results.filter(({ url }) => site.test(new URL(url).hostname));
    if (official.some(({ text }) => fact.test(text))) row.found = "in search";
    else {
      const read = await call("browser.readUrl", { url: row.firstUseful, question: objective }) as Page | undefined;
      if (read && fact.test(read.text)) row.found = "after a page read";
    }
  }
  rows.push(row);
}
browser.close();
console.table(rows.map(({ firstUseful, query, ...row }) => ({ query: query.slice(0, 40), site: URL.canParse(firstUseful) ? new URL(firstUseful).hostname : firstUseful, ...row })));
await mkdir("tmp/web-search", { recursive: true });
const file = `tmp/web-search/${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
await writeFile(file, JSON.stringify({ mode, rows }, null, 2) + "\n");
console.log(`Saved in ${file}`);
