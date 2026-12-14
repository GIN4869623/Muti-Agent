import { test } from "node:test";
import assert from "node:assert/strict";
import ts from "typescript";
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";

const dir = mkdtempSync(join(tmpdir(), "intent-dispatch-proxy-"));
const compile = path => ts.transpileModule(readFileSync(new URL(path, import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText;
writeFileSync(join(dir, "config.cjs"), "let config=null;exports.setConfig=v=>config=v;exports.loadIntentConfig=()=>config;");
writeFileSync(join(dir, "intent.cjs"), compile("../src/lib/integrations/intent.ts"));
writeFileSync(join(dir, "real-config.cjs"), compile("../src/lib/integrations/intent-config.ts"));
writeFileSync(join(dir, "route.cjs"), compile("../src/app/api/integrations/intent/route.ts")
  .replaceAll('"@/lib/integrations/intent-config"', '"./config.cjs"')
  .replaceAll('"@/lib/integrations/intent"', '"./intent.cjs"'));
const require = createRequire(import.meta.url);
const { GET, POST } = require(join(dir, "route.cjs"));
const { setConfig } = require(join(dir, "config.cjs"));
const { loadIntentConfig } = require(join(dir, "real-config.cjs"));
rmSync(dir, { recursive: true, force: true });

const config = { baseUrl: "http://intent.test:18003", token: "server-only-token", timeoutMs: 10000 };
const id = "req-" + "a".repeat(32);
const traceId = "d5344cb6357f341e57c6111e73c9c67d";
const pending = { request_id: id, status: "running", phase: "recognizing" };
const intent = { handling_mode: "direct", intent_type: "device_query", domain: "device_management", target_type: "usrp",
  action: "list", execution_mode: "read_only", required_capabilities: ["device.list"], provided_parameters: {},
  missing_parameters: [], needs_clarification: false, evidence: "查询设备", reason: "只读查询" };
const fixture = { request_id: id, user_request: "查询设备", status: "succeeded", phase: "completed", intent,
  handling_mode: "direct", execution_targets: ["device_manager"], orchestration_request_id: null,
  clarification_questions: [], plan_history: [], task_statuses: {}, results: {}, reviews: [], final_answer: "查询完成", error: null };
const post = (body, headers = {}) => new Request("http://console.test/api/integrations/intent", {
  method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json", ...headers },
});
const poll = () => new Request("http://console.test/api/integrations/intent?request_id=" + id);

test("requests start one backend dispatch job and cannot inject recognized intent or credentials", async t => {
  setConfig(config);
  let outgoing;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    outgoing = { url, options }; return Response.json(pending, { status: 202 });
  });
  const response = await POST(post({ request: "  查询设备  ", token: "untrusted", intent: { handling_mode: "physical" } }));
  assert.equal(response.status, 202);
  assert.deepEqual(await response.json(), pending);
  assert.equal(outgoing.url, config.baseUrl + "/api/intent/runs");
  assert.equal(outgoing.options.headers.Authorization, "Bearer " + config.token);
  assert.deepEqual(JSON.parse(outgoing.options.body), { request: "查询设备" });
  assert.equal(response.headers.get("cache-control"), "no-store");
});

test("polling preserves execution targets, orchestration handoff id and trace id", async t => {
  setConfig(config);
  for (const state of [fixture, { ...fixture, handling_mode: "orchestrated", intent: { ...intent, handling_mode: "orchestrated" },
    execution_targets: ["orchestrator"], orchestration_request_id: id, trace_id: traceId }]) {
    t.mock.method(globalThis, "fetch", async (url, options) => {
      assert.equal(url, config.baseUrl + "/api/intent/runs/" + id);
      assert.equal(options.method, "GET");
      return Response.json(state);
    });
    assert.deepEqual(await (await GET(poll())).json(), state);
    t.mock.restoreAll();
  }
});

test("recognition failure and clarification are returned as workflow states without fake success", async t => {
  setConfig(config);
  for (const state of [
    { ...fixture, status: "failed", phase: "failed", intent: null, handling_mode: null, execution_targets: [], final_answer: "模型不可用", error: "模型不可用" },
    { ...fixture, status: "needs_clarification", intent: { ...intent, needs_clarification: true, missing_parameters: ["gain_db"] },
      clarification_questions: ["请提供增益"], execution_targets: [], final_answer: "请补充参数" },
  ]) {
    t.mock.method(globalThis, "fetch", async () => Response.json(state));
    assert.deepEqual(await (await GET(poll())).json(), state);
    t.mock.restoreAll();
  }
});

test("health checks only the independent intent service and rejects a wrong service", async t => {
  setConfig(config);
  const health = { status: "ok", service: "intent", busy: false };
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url, config.baseUrl + "/health"); assert.equal(options.method, "GET");
    return Response.json(health);
  });
  assert.deepEqual(await (await GET()).json(), health);
  t.mock.restoreAll();
  t.mock.method(globalThis, "fetch", async () => Response.json({ ...health, service: "orchestration" }));
  assert.equal((await GET()).status, 502);
});

test("invalid requests, origins and poll ids never call a backend", async t => {
  const fetch = t.mock.method(globalThis, "fetch", async () => { throw new Error("unexpected"); });
  setConfig(null); assert.equal((await GET()).status, 503);
  setConfig(config);
  for (const body of [[], {}, { request: " " }, { request: 1 }, { request: "a".repeat(2001) }]) {
    assert.equal((await POST(post(body))).status, 400);
  }
  assert.equal((await POST(post({ request: "test" }, { "Content-Type": "text/plain" }))).status, 415);
  assert.equal((await POST(post({ request: "test" }, { Origin: "http://other.test" }))).status, 403);
  assert.equal((await GET(new Request("http://console.test/api/integrations/intent?request_id=../../health"))).status, 400);
  assert.equal(fetch.mock.callCount(), 0);
});

test("LAN Unicode submissions work and upstream busy, auth and timeout errors remain distinct", async t => {
  setConfig(config);
  t.mock.method(globalThis, "fetch", async (_, options) => {
    assert.equal(JSON.parse(options.body).request, "📡".repeat(1500));
    return Response.json(pending, { status: 202 });
  });
  assert.equal((await POST(post({ request: "📡".repeat(1500) }, { Origin: "http://192.168.1.103:3000", Host: "192.168.1.103:3000" }))).status, 202);
  t.mock.restoreAll();
  t.mock.method(globalThis, "fetch", async () => Response.json({ detail: "busy" }, { status: 429 }));
  assert.equal((await POST(post({ request: "test" }))).status, 429);
  t.mock.restoreAll();
  t.mock.method(globalThis, "fetch", async () => Response.json({ detail: config.token }, { status: 401 }));
  const auth = await GET(); assert.equal(auth.status, 502); assert.ok(!(await auth.text()).includes(config.token));
  t.mock.restoreAll();
  t.mock.method(globalThis, "fetch", async () => { throw new DOMException("timeout", "TimeoutError"); });
  assert.equal((await POST(post({ request: "test" }))).status, 504);
});

test("incomplete submissions and malformed run states are never accepted as successful execution", async t => {
  setConfig(config);
  t.mock.method(globalThis, "fetch", async () => Response.json({ intent }));
  assert.equal((await POST(post({ request: "test" }))).status, 502);
  t.mock.restoreAll();
  for (const state of [{ ...fixture, execution_targets: "knowledge" }, { ...fixture, phase: "invented" },
    { ...fixture, intent: { ...intent, handling_mode: "unknown" } }, { ...fixture, orchestration_request_id: "other-id" }]) {
    t.mock.method(globalThis, "fetch", async () => Response.json(state));
    assert.equal((await GET(poll())).status, 502);
    t.mock.restoreAll();
  }
});

test("server configuration supports shared or separate tokens and bounded per-request timeouts", t => {
  const names = ["INTENT_API_URL", "INTENT_API_TOKEN", "INTENT_API_TIMEOUT_MS", "ORCHESTRATOR_API_TOKEN"];
  const before = names.map(name => process.env[name]);
  t.after(() => names.forEach((name, i) => { if (before[i] === undefined) delete process.env[name]; else process.env[name] = before[i]; }));
  process.env.INTENT_API_URL = "http://192.168.1.106:18003/";
  process.env.ORCHESTRATOR_API_TOKEN = "shared"; delete process.env.INTENT_API_TOKEN;
  assert.equal(loadIntentConfig().token, "shared");
  process.env.INTENT_API_TOKEN = "separate"; assert.equal(loadIntentConfig().token, "separate");
  process.env.INTENT_API_TIMEOUT_MS = "10000"; assert.equal(loadIntentConfig().timeoutMs, 10000);
  process.env.INTENT_API_TIMEOUT_MS = "900000"; assert.equal(loadIntentConfig().timeoutMs, 10000);
  for (const url of ["file:///tmp", "http://user:pass@host", "http://host/path", "http://host?token=secret"]) {
    process.env.INTENT_API_URL = url; assert.equal(loadIntentConfig(), null);
  }
});
