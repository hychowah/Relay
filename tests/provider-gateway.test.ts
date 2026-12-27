import test from "node:test";
import assert from "node:assert/strict";
import { createServer, type RequestListener } from "node:http";
import { type AddressInfo, connect } from "node:net";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createKeyGate } from "../server/key-gate.ts";
import { startProviderGateway } from "../server/provider-gateway.ts";
import { startKeyGate } from "./fixtures/key-gate.ts";

async function listen(handler: RequestListener) {
  const server=createServer(handler);
  await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
  return {url:`http://127.0.0.1:${(server.address() as AddressInfo).port}`,close:()=>new Promise<void>(resolve=>{
    server.closeAllConnections(); server.close(()=>resolve());
  })};
}

test("gateway checks the agent's token and path, and key-gate gets a buffered body with Content-Length", async () => {
  for (const mode of ["anthropic","openai"] as const) {
    const auth=mode==="anthropic"?{header:"x-api-key",prefix:""}:{header:"authorization",prefix:"Bearer "};
    const received: Array<{key:unknown;length:unknown;chunked:unknown;body:string;path:string|undefined}>=[];
    const keyGate=await startKeyGate(async (req,res)=>{
      let body="";for await(const chunk of req) body+=chunk;
      received.push({key:req.headers[auth.header],length:req.headers["content-length"],chunked:req.headers["transfer-encoding"],body,path:req.url});
      assert.equal(req.headers.cookie,undefined);
      res.writeHead(200,{"Content-Type":"text/event-stream"}).end("data: synthetic reply\n\n");
    });
    const gateway=await startProviderGateway(mode,createKeyGate(keyGate.dataDir,keyGate.url));
    const send=(path="/messages?beta=true",token=gateway.token,method="POST")=>fetch(gateway.url+path,{
      method,headers:{[auth.header]:auth.prefix+token,"content-type":"application/json",cookie:"must-not-forward"},
      ...(method==="POST"?{body:new ReadableStream({start(c){c.enqueue(new TextEncoder().encode('{"message":"synthetic"}'));c.close();}}),duplex:"half"}:{}),
    } as RequestInit);
    try {
      assert.equal((await send(undefined,"wrong-token")).status,403);
      assert.equal((await send(undefined,undefined,"GET")).status,400);
      assert.equal((await send("/../../key-gate/status")).status,400,"Only paths under the base path go through");
      const raw=await new Promise<string>((resolve,reject)=>{
        const socket=connect(Number(new URL(gateway.url).port),"127.0.0.1",()=>
          socket.end(`POST // HTTP/1.1\r\nHost: x\r\n${auth.header}: ${auth.prefix}${gateway.token}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`));
        let answer="";socket.on("data",chunk=>{answer+=chunk;}).on("end",()=>resolve(answer)).on("error",reject);
      });
      assert.match(raw,/^HTTP\/1\.1 400/,"A target URL cannot parse gets 400, not a crash");
      const response=await send();
      assert.equal(response.status,200);
      assert.equal(response.headers.get("content-type"),"text/event-stream");
      assert.match(await response.text(),/synthetic reply/);
      assert.deepEqual(received,[{key:auth.prefix+`fake-${mode}-key`,length:"23",chunked:undefined,
        body:'{"message":"synthetic"}',path:"/v1/messages?beta=true"}]);
    } finally {await gateway.close();await keyGate.close();}
  }
});

test("gateway gives key-gate's refusals the adapters' error shape and passes the provider's own errors unchanged", async () => {
  let reply: "provider-error"|"drop"="provider-error";
  let upstream=0;
  const keyGate=await startKeyGate((req,res)=>{
    upstream++;
    if (reply==="drop") {req.socket.destroy();return;}
    res.writeHead(429,{"Content-Type":"application/json"}).end('{"type":"error","error":{"type":"rate_limit_error","message":"slow down"}}');
  });
  const gateway=await startProviderGateway("anthropic",createKeyGate(keyGate.dataDir,keyGate.url));
  const send=()=>fetch(gateway.url+"/messages",{method:"POST",headers:{"x-api-key":gateway.token},body:"{}"});
  const error=async (response: Response)=>({status:response.status,body:await response.json()});
  try {
    assert.deepEqual(await error(await send()),{status:429,body:{type:"error",error:{type:"rate_limit_error",message:"slow down"}}});
    reply="drop";
    const unreachable=await error(await send());
    assert.equal(unreachable.status,502,"key-gate's 502 keeps its status, so the adapter may retry");
    assert.equal(unreachable.body.type,"error");
    assert.equal(unreachable.body.error.type,"api_error");
    assert.ok(unreachable.body.error.message.startsWith("key-gate could not reach 127.0.0.1 ("),"The message is key-gate's own");
    keyGate.setNordVPN(false);
    upstream=0;
    assert.deepEqual(await error(await send()),{status:403,body:{type:"error",error:{type:"permission_error",
      message:"NordVPN is not connected, so key-gate refused the request. Connect NordVPN and try again. No API request was sent."}}});
    await writeFile(join(keyGate.dataDir,"key-gate","anthropic"),"a-cancelled-pass\n");
    assert.deepEqual(await error(await send()),{status:401,body:{type:"error",error:{type:"api_error",
      message:"key-gate does not know this pass: it is wrong or was cancelled. No API request was sent."}}});
    await rm(join(keyGate.dataDir,"key-gate","anthropic"));
    const missing=await error(await send());
    assert.equal(missing.status,403);
    assert.match(missing.body.error.message,/^Relay has no key-gate pass for Claude\. .*No API request was sent\.$/);
    assert.equal(upstream,0);
  } finally {await gateway.close();await keyGate.close();}
});

test("gateway streams without buffering the answer, cancels upstream work, and never follows redirects", async () => {
  let redirected=0, cancelled!:()=>void;
  const upstreamCancelled=new Promise<void>(resolve=>{cancelled=resolve;});
  const other=await listen((_req,res)=>{redirected++;res.end("unexpected");});
  const keyGate=await startKeyGate((req,res)=>{
    if(req.url==="/v1/redirect") {res.writeHead(307,{Location:other.url+"/stolen"}).end();return;}
    res.writeHead(200,{"Content-Type":"text/event-stream"});
    res.write("data: first event\n\n");
    res.on("close",cancelled);
  });
  const gateway=await startProviderGateway("deepseek",createKeyGate(keyGate.dataDir,keyGate.url));
  const headers={authorization:"Bearer "+gateway.token};
  try {
    const abort=new AbortController();
    const response=await fetch(gateway.url+"/stream",{method:"POST",headers,body:"{}",signal:abort.signal});
    const reader=response.body!.getReader();
    assert.match(new TextDecoder().decode((await reader.read()).value),/first event/);
    abort.abort();
    await Promise.race([upstreamCancelled,new Promise((_,reject)=>setTimeout(()=>reject(Error("Upstream was not cancelled")),2000).unref())]);
    const redirect=await fetch(gateway.url+"/redirect",{method:"POST",headers,body:"{}"});
    assert.equal(redirect.status,403);
    assert.equal((await redirect.json()).error.message,"Relay got no usable answer from key-gate.");
    assert.equal(redirected,0);
  } finally {await gateway.close();await keyGate.close();await other.close();}
});

test("gateway keeps the step's name to itself and gives what the provider answered to it, but no refusal of key-gate", async t => {
  const upstream: Array<Record<string,unknown>>=[];
  let reply: (body: string) => [number,string,string];
  const keyGate=await startKeyGate(async (req,res)=>{
    upstream.push(req.headers);
    let body="";for await(const chunk of req) body+=chunk;
    const [status,type,text]=reply(body);
    res.writeHead(status,{"Content-Type":type}).end(text);
  });
  const answered: unknown[]=[], warn=t.mock.method(console,"warn",()=>{});
  const link=createKeyGate(keyGate.dataDir,keyGate.url), sent: string[]=[];
  const gateway=await startProviderGateway("openai",{...link,send:(mode,path,request)=>{sent.push(...new Headers(request.headers).keys());return link.send(mode,path,request);}},
    (step,delivery)=>{if(step==="broken/1") throw new Error("full");answered.push([step,delivery]);});
  const send=async (step: string|undefined,answer: typeof reply)=>{
    reply=answer;
    const response=await fetch(gateway.url+"/responses",{method:"POST",headers:{authorization:`Bearer ${gateway.token}`,...(step?{"x-relay-step":step}:{})},body:"{}"});
    return await response.text();
  };
  try {
    const long=`event: response.created\ndata: ${JSON.stringify({type:"response.created",response:{instructions:"x".repeat(200_000),model:"gpt-real"}})}\n\ndata: {"model":"later"}\n\n`;
    const stream: typeof reply=()=>[200,"text/event-stream",long];
    assert.equal(await send("run/1",stream),long);
    assert.equal(await send(undefined,stream),long);
    assert.equal(await send("broken/1",stream),long,"A record that fails does not touch the answer");
    await send("run/2",()=>[429,"application/json",'{"error":{"message":"slow down"}}']);
    await send("run/4",()=>[200,"text/event-stream",'data: {"model":"other-lines"}\r\n\r\n']);
    keyGate.setNordVPN(false);
    assert.match(await send("run/3",stream),/NordVPN is not connected/);
    assert.deepEqual(answered,[["run/1",{status:200}],["run/1",{status:200,model:"gpt-real"}],["run/2",{status:429}],
      ["run/4",{status:200}],["run/4",{status:200,model:"other-lines"}]]);
    assert.ok(warn.mock.callCount()>0 && upstream.length===5 && sent.includes("content-length"));
    assert.ok(!sent.includes("x-relay-step") && !upstream.some(headers=>"x-relay-step" in headers));
  } finally {await gateway.close();await keyGate.close();}
});
