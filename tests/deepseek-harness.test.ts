import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { createKeyGate } from "../server/key-gate.ts";
import { startProviderGateway } from "../server/provider-gateway.ts";
import { Harness, type Screenshot } from "../server/harness.ts";
import { mayLeave } from "../server/evaluation/outgoing.ts";
import { startKeyGate } from "./fixtures/key-gate.ts";
import { wires } from "./fixtures/wire.ts";

test("DeepSeek's adapter reaches the provider through key-gate and shows key-gate's refusal after one request", {timeout:30_000}, async () => {
  await mkdir(resolve("tmp"),{recursive:true});
  const dir=await mkdtemp(resolve("tmp/deepseek-wire-"));
  const requests: any[]=[];
  const calls: string[]=[];
  const keyGate=await startKeyGate(async (req,res) => {
    let raw="";
    for await (const chunk of req) raw+=chunk;
    const body=JSON.parse(raw);
    requests.push({path:req.url,key:req.headers.authorization,body});
    const tool=body.tools.find((item: any)=>item.function.name.endsWith("app_call"));
    const first=!body.messages.some((message: any)=>message.role==="tool");
    res.writeHead(200,{"Content-Type":"text/event-stream"});
    const chunk=(delta: object, finish: string|null=null) => res.write(`data: ${JSON.stringify({id:`chat_${requests.length}`,object:"chat.completion.chunk",
      created:1,model:body.model,choices:[{index:0,delta,finish_reason:finish}],...(finish?{usage:{prompt_tokens:20,completion_tokens:12,total_tokens:32}}:{})})}\n\n`);
    if (first) chunk({role:"assistant",tool_calls:[{index:0,id:"call_1",type:"function",
      function:{name:tool.function.name,arguments:'{"appId":"research","operation":"sample.frame","arguments":{}}'}}]});
    else chunk({role:"assistant",content:"DeepSeek tool round trip completed."});
    chunk({}, first?"tool_calls":"stop");
    res.end("data: [DONE]\n\n");
  });
  const link=createKeyGate(keyGate.dataDir,keyGate.url);
  let sent=0;
  const counted={...link,send:(...args: Parameters<typeof link.send>)=>{sent++;return link.send(...args);}};
  const gateway=await startProviderGateway("deepseek",counted);
  let harness: Harness | undefined;
  try {
    harness=await Harness.start({dataDir:dir,mode:"deepseek",model:"deepseek-flash",gateway:{url:gateway.url,token:gateway.token},
      toolHandler:async (_session,name)=>{calls.push(name);return {data:{label:"Synthetic frame"}};}});
    const passes=await Promise.all(["anthropic","deepseek","openai"].map(p=>readFile(join(keyGate.dataDir,"key-gate",p),"utf8")));
    const config=await readFile(join(dir,"opencode/config/opencode.json"),"utf8");
    const environment=await readFile(`/proc/${harness["child"]!.pid}/environ`,"utf8");
    for (const pass of passes) {
      assert.ok(!config.includes(pass.trim()),"opencode.json holds no pass");
      assert.ok(!environment.includes(pass.trim()),"The agent's environment holds no pass");
    }
    const session=await harness.createSession("DeepSeek through key-gate");
    const settle=async()=>{
      let state=await harness!.inspect(session);
      for(let n=0;state.status==="running" && n<150;n++) {
        await new Promise(resolve=>setTimeout(resolve,50));
        state=await harness!.inspect(session);
      }
      return state;
    };
    await harness.prompt(session,"Get the synthetic frame then answer.");
    let state=await settle();
    assert.equal(state.status,"idle",state.error);
    assert.deepEqual(calls,["app_call"]);
    assert.equal(requests.length,2);
    for(const request of requests) {
      assert.equal(new URL(request.path,"http://fixture").pathname,"/v1/chat/completions");
      assert.equal(request.key,"Bearer fake-deepseek-key","The upstream sees only key-gate's key");
      assert.equal(request.body.max_tokens,64_000,"Room for the thinking and the answer");
    }
    assert.ok(JSON.stringify(state.messages).includes("DeepSeek tool round trip completed."));
    keyGate.setNordVPN(false);
    sent=0;
    await harness.prompt(session,"One more question.");
    state=await settle();
    assert.equal(state.status,"error");
    assert.match(state.error||"",/NordVPN is not connected, so key-gate refused the request/);
    assert.equal(sent,1,"The adapter does not retry key-gate's refusal");
    assert.equal(requests.length,2,"Nothing reaches the provider while NordVPN is down");
  } finally {
    await harness?.close();
    await gateway.close();
    await keyGate.close();
    await rm(dir,{recursive:true,force:true});
  }
});

const png = "iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAKklEQVR4nO3NMQ0AAAgDsPn/cILEqeAgadK/meypCAQCgUAgEAgEgi9BAZhHBEy8PGiYAAAAAElFTkSuQmCC";
/** Says it to the agent and waits for the end of its answer. */
async function said(harness: Harness, session: string, text: string, image?: Screenshot) {
  await harness.prompt(session, text, undefined, undefined, undefined, image);
  while ((await harness.inspect(session)).status === "running") await new Promise((resolve) => setTimeout(resolve, 50));
}

test("a chat that goes on with deepseek-v4-pro is told of each picture that this model cannot see", { timeout: 60_000 }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "deepseek-switch-")), { sent, connection } = wires(({ results }) => results ? { text: "Seen." } : { calls: [{ tool: "app_call", input: { appId: "research", operation: "sample.frame", arguments: {} } }] });
  const gateway = await startProviderGateway("deepseek", connection);
  t.after(async () => { await gateway.close(); await rm(dir, { recursive: true, force: true }); });
  const start = (model: string) => Harness.start({ dataDir: dir, mode: "deepseek", model, gateway, toolHandler: async () => ({ data: { label: "Synthetic frame" }, image: { mimeType: "image/png", base64: png } }) });
  const flash = await start("deepseek-flash");
  let session = "";
  try {
    session = await flash.createSession("Pictures");
    await said(flash, session, "What is this?", { png, relayFile: "screenshot-1" });
  } finally { await flash.close(); }
  const before = sent.length, pro = await start("deepseek-v4-pro");
  try { await said(pro, session, "And now?"); } finally { await pro.close(); }
  assert.deepEqual([before, sent.length], [2, 3]);
  const { model, messages } = sent[2].body, asked = messages.find(({ role, content }: any) => role === "user" && content.includes("What is this?"));
  assert.equal(model, "deepseek-v4-pro");
  assert.doesNotMatch(JSON.stringify(messages), /image_url|base64/);
  assert.match(messages.find(({ role }: any) => role === "tool").content, /Synthetic frame[\s\S]*active model cannot view PNG attachments/);
  assert.match(asked.content, /does not support image input/);
});

test("deepseek-flash gets the user's and a tool's pictures in the one form that may leave, and deepseek-v4-pro gets none", { timeout: 60_000 }, async (t) => {
  for (const [model, takes] of [["deepseek-flash", true], ["deepseek-v4-pro", false]] as const) {
    const dir = await mkdtemp(join(tmpdir(), "deepseek-pictures-")), { sent, connection } = wires(({ results }) => results ? { text: "Seen." } : { calls: [{ tool: "app_call", input: { appId: "research", operation: "sample.frame", arguments: {} } }] });
    const gateway = await startProviderGateway("deepseek", connection);
    t.after(async () => { await gateway.close(); await rm(dir, { recursive: true, force: true }); });
    const harness = await Harness.start({ dataDir: dir, mode: "deepseek", model, gateway, toolHandler: async () => ({ data: { label: "Synthetic frame" }, image: { mimeType: "image/png", base64: png } }) });
    try {
      const session = await harness.createSession("Pictures");
      await said(harness, session, "What is this?", takes ? { png, relayFile: "screenshot-1" } : undefined);
      const shown = { type: "image_url", image_url: { url: `data:image/png;base64,${png}` } }, { messages, tools } = sent[1].body;
      const pictures = messages.flatMap(({ role, content }: any) => Array.isArray(content) ? content.filter(({ type }) => type !== "text").map((part) => [role, part]) : []);
      assert.deepEqual([sent.length, pictures], [2, takes ? [["user", shown], ["user", shown]] : []], model);
      assert.equal(tools.some((tool: any) => tool.function.name === "app_screen"), takes, "Whether it can look at the screen");
      assert.equal(/active model cannot view PNG attachments/.test(JSON.stringify(messages)), !takes);
      assert.ok(takes || !JSON.stringify(sent).includes(png.slice(0, 40)));
      for (const { path, headers, body } of sent) assert.equal(mayLeave("deepseek", model, { path, headers: Object.fromEntries(["content-type", "accept"].filter((name) => name in headers).map((name) => [name, headers[name]])), body: JSON.stringify(body) }, { pictures: true }), true, model);
    } finally { await harness.close(); }
  }
});
