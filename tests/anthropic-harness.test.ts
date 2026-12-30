import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { resolve, join } from "node:path";
import { createKeyGate } from "../server/key-gate.ts";
import { startProviderGateway } from "../server/provider-gateway.ts";
import { Harness } from "../server/harness.ts";
import { startKeyGate } from "./fixtures/key-gate.ts";

test("Claude's native Messages adapter receives a Relay tool image without DeepSeek options", {timeout:30_000}, async () => {
  await mkdir(resolve("tmp"),{recursive:true});
  const dir=await mkdtemp(resolve("tmp/claude-wire-"));
  const png = "iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAKklEQVR4nO3NMQ0AAAgDsPn/cILEqeAgadK/meypCAQCgUAgEAgEgi9BAZhHBEy8PGiYAAAAAElFTkSuQmCC";
  const requests: any[]=[];
  const calls: string[]=[];
  const keyGate=await startKeyGate(async (req,res) => {
    let raw="";
    for await (const chunk of req) raw+=chunk;
    const body=JSON.parse(raw);
    requests.push({path:req.url,key:req.headers["x-api-key"],body});
    const tool=body.tools.find((item: any)=>item.name.endsWith("app_call"));
    const first=!body.messages.some((message: any)=>Array.isArray(message.content) && message.content.some((item: any)=>item.type==="tool_result"));
    res.writeHead(200,{"Content-Type":"text/event-stream"});
    const event=(type:string,value:object) => res.write(`event: ${type}\ndata: ${JSON.stringify({type,...value})}\n\n`);
    event("message_start",{message:{id:`msg_${requests.length}`,type:"message",role:"assistant",model:body.model,content:[],stop_reason:null,stop_sequence:null,usage:{input_tokens:20,output_tokens:0}}});
    event("content_block_start",{index:0,content_block:first?{type:"tool_use",id:"tool_discover",name:tool.name,input:{}}:{type:"text",text:""}});
    event("content_block_delta",{index:0,delta:first?{type:"input_json_delta",partial_json:'{"appId":"research","operation":"sample.frame","arguments":{}}'}:{type:"text_delta",text:"Claude tool round trip completed."}});
    event("content_block_stop",{index:0});
    if (first) {
      const screen = body.tools.find((item: any) => item.name.endsWith("app_screen"));
      event("content_block_start", {index:1, content_block:{type:"tool_use", id:"screen", name:screen.name, input:{}}});
      event("content_block_delta", {index:1, delta:{type:"input_json_delta", partial_json:"{}"}});
      event("content_block_stop", {index:1});
    }
    event("message_delta",{delta:{stop_reason:first?"tool_use":"end_turn",stop_sequence:null},usage:{output_tokens:12}});
    event("message_stop",{});
    res.end();
  });
  let harness: Harness | undefined;
  let gateway: Awaited<ReturnType<typeof startProviderGateway>> | undefined;
  const link=createKeyGate(keyGate.dataDir,keyGate.url);
  let sent=0;
  const counted={...link,send:(...args: Parameters<typeof link.send>)=>{sent++;return link.send(...args);}};
  try {
    harness=await Harness.start({dataDir:dir,mode:"fixture",model:"deepseek-flash",
      toolHandler:async ()=>assert.fail("Normal fixture chat must not call tools")});
    const session=await harness.createSession("Existing conversation");
    await harness.prompt(session,"Hello from the previous provider.");
    for(let n=0;(await harness.inspect(session)).status==="running" && n<150;n++)
      await new Promise(resolve=>setTimeout(resolve,50));
    assert.equal((await harness.inspect(session)).status,"idle");
    await harness.close();
    gateway = await startProviderGateway("anthropic", counted);
    harness=await Harness.start({dataDir:dir,mode:"anthropic",model:"claude-sonnet-5-5", gateway: {url:gateway.url, token:gateway.token},
      toolHandler:async (_session,name)=>{calls.push(name);return {data:{label:"Synthetic frame"},image:{mimeType:"image/png",base64:png}};}});
    const path=join(dir,"opencode/config/opencode.json");
    const config=JSON.parse(await readFile(path,"utf8"));
    assert.equal(config.providers.anthropic.package,"@opencode/ai/providers/anthropic");
    assert.deepEqual(config.providers.anthropic.env,["ANTHROPIC_API_KEY"]);
    const passes=await Promise.all(["anthropic","deepseek","openai"].map(p=>readFile(join(keyGate.dataDir,"key-gate",p),"utf8")));
    const environment=await readFile(`/proc/${harness["child"]!.pid}/environ`,"utf8");
    for (const pass of passes) {
      assert.ok(!JSON.stringify(config).includes(pass.trim()),"opencode.json holds no pass");
      assert.ok(!environment.includes(pass.trim()),"The agent's environment holds no pass");
    }
    assert.match(config.providers.anthropic.settings.baseURL, /^http:\/\/127\.0\.0\.1:/);
    await harness.prompt(session,"Get the synthetic frame then answer.",undefined,undefined,"max",{png,relayFile:"screenshot-1"});
    let state=await harness.inspect(session);
    for(let n=0;state.status==="running" && n<150;n++) {
      await new Promise(resolve=>setTimeout(resolve,50));
      state=await harness.inspect(session);
    }
    assert.equal(state.status,"idle",state.error);
    assert.deepEqual(calls.sort(),["app_call", "app_screen"]);
    assert.ok(JSON.stringify(requests[0].body.messages).includes("Hello from the previous provider."));
    assert.equal(requests.length,2);
    for(const request of requests) {
      assert.equal(new URL(request.path,"http://fixture").pathname,"/v1/messages");
      assert.equal(request.key,"fake-anthropic-key");
      assert.equal(request.body.model,"claude-sonnet-5-5");
      assert.equal(request.body.max_tokens,8192);
      assert.equal(request.body.reasoning_effort,undefined);
    }
    assert.ok(JSON.stringify(state.messages).includes("Claude tool round trip completed."));
    assert.equal(sent,2,"Every model call, including the tool continuation, went through key-gate");
    assert.ok(requests[0].body.messages.some((message: any) => Array.isArray(message.content) &&
      message.content.some((part: any) => part.type === "image" && part.source.media_type === "image/png" && part.source.data === png)));
    assert.ok(JSON.stringify(requests[0].body.messages).includes('<relay_screenshot>{\\"relayFile\\":\\"screenshot-1\\"}</relay_screenshot>'),
      "The model learns the screenshot's relayFile id");
    const results = requests[1].body.messages.flatMap((message: any) => message.content)
      .filter((part: any) => part.type === "tool_result");
    const screen = results.find((part: any) => part.tool_use_id === "screen").content;
    assert.ok(screen.some((part: any) => part.type === "image" && part.source.data === png));
    const output = results.find((part: any) => part.tool_use_id === "tool_discover").content;
    assert.ok(Array.isArray(output));
    assert.ok(output.some((part: any) => part.type === "image" && part.source.media_type === "image/png" && part.source.data === png));
    assert.ok(output.some((part: any) => part.type === "text" && part.text.includes("Synthetic frame") && !part.text.includes(png)));
    keyGate.setNordVPN(false);
    sent=0;
    await harness.prompt(session, "One more question.");
    for(let n=0;n<150;n++) {
      state = await harness.inspect(session);
      if (state.status !== "running") break;
      await new Promise(resolve=>setTimeout(resolve,50));
    }
    assert.equal(state.status, "error");
    assert.match(state.error || "", /NordVPN is not connected, so key-gate refused the request/);
    assert.equal(sent, 1, "The adapter does not retry key-gate's refusal");
    assert.equal(requests.length, 2, "Nothing reaches the provider while NordVPN is down");
  } finally {
    await harness?.close();
    await gateway?.close();
    await keyGate.close();
    await rm(dir,{recursive:true,force:true});
  }
});
