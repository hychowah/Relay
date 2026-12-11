import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { resolve, join } from "node:path";
import { createKeyGate } from "../server/key-gate.ts";
import { startProviderGateway } from "../server/provider-gateway.ts";
import { Harness } from "../server/harness.ts";
import { startKeyGate } from "./fixtures/key-gate.ts";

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
