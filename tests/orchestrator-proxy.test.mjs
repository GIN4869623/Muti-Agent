import { test } from "node:test";
import assert from "node:assert/strict";
import ts from "typescript";
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";

const dir = mkdtempSync(join(tmpdir(), "orchestrator-proxy-"));
const compile = (url) => ts.transpileModule(readFileSync(url, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText;
writeFileSync(join(dir, "config.cjs"), "let config=null;exports.setConfig=v=>config=v;exports.loadOrchestratorConfig=()=>config;");
writeFileSync(join(dir, "route.cjs"), compile(new URL("../src/app/api/integrations/orchestrator/route.ts", import.meta.url))
  .replaceAll('"@/lib/integrations/orchestrator-config"', '"./config.cjs"'));
writeFileSync(join(dir, "real-config.cjs"), compile(new URL("../src/lib/integrations/orchestrator-config.ts", import.meta.url)));
const require = createRequire(import.meta.url);
const { GET, POST } = require(join(dir, "route.cjs"));
const { setConfig } = require(join(dir, "config.cjs"));
const { loadOrchestratorConfig } = require(join(dir, "real-config.cjs"));
rmSync(dir, { recursive: true, force: true });

const config = { baseUrl: "http://orchestrator.test:18002", token: "server-only-token", timeoutMs: 600000 };
const request = (body, headers = {}) => new Request("http://console.test/api/integrations/orchestrator", {
  method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json", ...headers },
});
const fixture = { request_id: "req-123", status: "succeeded", final_answer: "已完成", plan_history: [], results: {} };

test("proxy uses server credentials and preserves full workflow results", async t => {
  setConfig(config);
  let outgoing;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    outgoing = { url, options }; return Response.json(fixture);
  });
  const response = await POST(request({ request: "  解释 QPSK  ", token: "client-supplied", planner: "untrusted" }));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), fixture);
  assert.equal(outgoing.url, `${config.baseUrl}/api/orchestrator/runs`);
  assert.equal(outgoing.options.headers.Authorization, `Bearer ${config.token}`);
  assert.deepEqual(JSON.parse(outgoing.options.body), { request: "解释 QPSK" });
  assert.equal(response.headers.get("cache-control"), "no-store");
});

test("health checks the actual backend and never exposes its token", async t => {
  setConfig(config);
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url, `${config.baseUrl}/health`);
    assert.equal(options.method, "GET");
    return Response.json({ status: "ok", busy: false });
  });
  assert.deepEqual(await (await GET()).json(), { status: "ok", busy: false });
});

test("split-service results preserve intent, routing and clarification fields", async t => {
  setConfig(config);
  for (const handling_mode of ["direct", "fixed_workflow", "orchestrated"]) {
    const result = { ...fixture, handling_mode, intent: { handling_mode, intent_type: "device_query" },
      clarification_questions: ["请补充频率"], runtime: { intent_service: "http://intent.test:18003" } };
    t.mock.method(globalThis, "fetch", async () => Response.json(result));
    assert.deepEqual(await (await POST(request({ request: "查询设备" }))).json(), result);
    t.mock.restoreAll();
  }
});

test("long runs return immediately and can be polled by request id", async t => {
  setConfig(config);
  const id = `req-${"a".repeat(32)}`;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (options.method === "POST") return Response.json({ request_id: id, status: "running" }, { status: 202 });
    assert.equal(url, `${config.baseUrl}/api/orchestrator/runs/${id}`);
    return Response.json({ ...fixture, request_id: id });
  });
  assert.equal((await POST(request({ request: "长任务" }))).status, 202);
  const poll = new Request(`http://console.test/api/integrations/orchestrator?request_id=${id}`);
  assert.equal((await (await GET(poll)).json()).status, "succeeded");
  assert.equal((await GET(new Request("http://console.test/api/integrations/orchestrator?request_id=../../health"))).status, 400);
});

test("missing configuration and invalid requests do not call the backend", async t => {
  const fetch = t.mock.method(globalThis, "fetch", async () => { throw new Error("unexpected"); });
  setConfig(null);
  assert.equal((await GET()).status, 503);
  setConfig(config);
  for (const body of [[], {}, { request: " " }, { request: 1 }, { request: "a".repeat(2001) }]) {
    assert.equal((await POST(request(body))).status, 400);
  }
  assert.equal((await POST(request({ request: "test" }, { "Content-Type": "text/plain" }))).status, 415);
  assert.equal((await POST(request({ request: "test" }, { Origin: "http://other.test" }))).status, 403);
  assert.equal(fetch.mock.callCount(), 0);
});

test("same-host browser submissions work with the LAN Host header", async t => {
  setConfig(config);
  t.mock.method(globalThis, "fetch", async () => Response.json(fixture));
  const response = await POST(request({ request: "查询设备" }, { Origin: "http://192.168.1.103:3000", Host: "192.168.1.103:3000" }));
  assert.equal(response.status, 200);
});

test("busy and planning errors preserve the backend status and detail", async t => {
  setConfig(config);
  for (const status of [429, 422]) {
    t.mock.method(globalThis, "fetch", async () => Response.json({ detail: "请等待或补充参数" }, { status }));
    const response = await POST(request({ request: "test" }));
    assert.equal(response.status, status);
    assert.equal((await response.json()).detail, "请等待或补充参数");
    t.mock.restoreAll();
  }
});

test("authentication errors and timeouts produce useful errors without leaking credentials", async t => {
  setConfig(config);
  t.mock.method(globalThis, "fetch", async () => Response.json({ detail: "upstream auth" }, { status: 401 }));
  assert.equal((await GET()).status, 502);
  t.mock.restoreAll();
  t.mock.method(globalThis, "fetch", async () => { throw new DOMException("timeout", "TimeoutError"); });
  const response = await POST(request({ request: "test" }));
  assert.equal(response.status, 504);
  assert.match((await response.json()).detail, /结果尚未确认/);
});

test("configuration restricts upstreams to a base HTTP URL and a valid timeout", t => {
  const names = ["ORCHESTRATOR_API_URL", "ORCHESTRATOR_API_TOKEN", "ORCHESTRATOR_API_TIMEOUT_MS"];
  const before = names.map(name => process.env[name]);
  t.after(() => names.forEach((name, index) => {
    if (before[index] === undefined) delete process.env[name];
    else process.env[name] = before[index];
  }));
  process.env.ORCHESTRATOR_API_URL = "http://192.168.1.106:18002/";
  process.env.ORCHESTRATOR_API_TOKEN = "secret";
  process.env.ORCHESTRATOR_API_TIMEOUT_MS = "600000";
  assert.equal(loadOrchestratorConfig().baseUrl, "http://192.168.1.106:18002");
  assert.equal(loadOrchestratorConfig().timeoutMs, 600000);
  for (const bad of ["file:///tmp/test", "http://user:pass@host", "http://host/other", "http://host?query=yes"]) {
    process.env.ORCHESTRATOR_API_URL = bad;
    assert.equal(loadOrchestratorConfig(), null);
  }
});
