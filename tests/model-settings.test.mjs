import { test } from 'node:test';
import assert from 'node:assert/strict';
import ts from 'typescript';
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
const dir=mkdtempSync(join(tmpdir(),'model-route-'));
const compile=path=>ts.transpileModule(readFileSync(new URL(path,import.meta.url),'utf8'),{
  compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020},
}).outputText;
writeFileSync(join(dir,'settings.cjs'),compile('../src/lib/integrations/model-settings.ts'));
writeFileSync(join(dir,'intent.cjs'),'exports.loadIntentConfig=()=>({baseUrl:"http://intent.test:18003",token:"intent-private-token"});');
writeFileSync(join(dir,'orchestrator.cjs'),'exports.loadOrchestratorConfig=()=>({baseUrl:"http://planner.test:18002",token:"planner-private-token"});');
writeFileSync(join(dir,'route.cjs'),compile('../src/app/api/integrations/models/route.ts')
  .replaceAll('"@/lib/integrations/model-settings"','"./settings.cjs"')
  .replaceAll('"@/lib/integrations/intent-config"','"./intent.cjs"')
  .replaceAll('"@/lib/integrations/orchestrator-config"','"./orchestrator.cjs"'));
const require=createRequire(import.meta.url);
const {GET,POST}=require(join(dir,'route.cjs'));
const {isModelSettings}=require(join(dir,'settings.cjs'));
rmSync(dir,{recursive:true,force:true});
const state={provider:'ollama',model:'local-test',providers:[
  {id:'ollama',label:'本地 Ollama',model:'local-test',configured:true,detail:null},
  {id:'deepseek',label:'云端 DeepSeek',model:'deepseek-flash',configured:true,detail:null},
]};
const request=(service='intent',body,headers={})=>new Request('http://console.test/api/integrations/models?service='+service,{
  method:body===undefined?'GET':'POST',...(body===undefined?{}:{body:JSON.stringify(body)}),
  headers:{'Content-Type':'application/json',...headers},
});
test('provider queries and selections route independently with only server credentials',async t=>{
  let outgoing;
  t.mock.method(globalThis,'fetch',async(url,options)=>{outgoing={url,options};return Response.json({...state,api_key:'unexpected-upstream-secret'});});
  for(const service of ['intent','orchestrator']){
    const response=await GET(request(service));
    assert.equal(response.status,200);
    assert.equal(outgoing.url,service==='intent'?'http://intent.test:18003/api/model':'http://planner.test:18002/api/model');
    assert.equal(outgoing.options.headers.Authorization,service==='intent'?'Bearer intent-private-token':'Bearer planner-private-token');
    const data=await response.json();assert.deepEqual(data,state);assert.equal(data.api_key,undefined);
    assert.equal((await POST(request(service,{provider:'deepseek'}))).status,200);
    assert.deepEqual(JSON.parse(outgoing.options.body),{provider:'deepseek'});
  }
});
test('arbitrary targets, credentials, and cross-origin mutations never reach backend',async t=>{
  const send=t.mock.method(globalThis,'fetch',async()=>Response.json(state));
  assert.equal((await GET(request('other'))).status,400);
  for(const body of [{provider:'other'},{provider:'deepseek',api_key:'injected'},[],{provider:[]}]){
    assert.equal((await POST(request('intent',body))).status,400);
  }
  assert.equal((await POST(request('intent',{provider:'deepseek'},{Origin:'http://other.test'}))).status,403);
  assert.equal(send.mock.callCount(),0);
});
test('backend busy, missing credential and authentication errors stay explicit',async t=>{
  for(const status of [400,409,401]){
    t.mock.method(globalThis,'fetch',async()=>Response.json({detail:'当前不可切换'}, {status}));
    const response=await POST(request('intent',{provider:'deepseek'}));
    assert.equal(response.status,status===401?502:status);t.mock.restoreAll();
  }
});
test('malformed provider lists are rejected rather than enabling an unknown path',async t=>{
  const invalid={...state,providers:[state.providers[0],state.providers[0]]};
  assert.equal(isModelSettings(invalid),false);
  t.mock.method(globalThis,'fetch',async()=>Response.json(invalid));
  assert.equal((await GET(request())).status,502);
});
