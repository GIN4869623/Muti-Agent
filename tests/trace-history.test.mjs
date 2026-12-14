import { test } from "node:test";
import assert from "node:assert/strict";
import ts from "typescript";
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";

const dir = mkdtempSync(join(tmpdir(), "trace-history-"));
const compile = path => ts.transpileModule(readFileSync(new URL(path, import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText;
writeFileSync(join(dir, "trace-history.cjs"), compile("../src/lib/integrations/trace-history.ts"));
writeFileSync(join(dir, "route.cjs"), compile("../src/app/api/integrations/trace-history/route.ts")
  .replaceAll('"@/lib/integrations/trace-history"', '"./trace-history.cjs"'));
const require = createRequire(import.meta.url);
const { GET } = require(join(dir, "route.cjs"));
const { buildTraceRows } = require(join(dir, "trace-history.cjs"));
rmSync(dir, { recursive: true, force: true });

const traceId = "d5344cb6357f341e57c6111e73c9c67d";
const root = {
  name: "console.request", context: { trace_id: traceId, span_id: "parent" }, parent_id: null,
  start_time: "2026-12-04T07:16:24.950429+00:00", end_time: "2026-12-04T07:16:44.663542+00:00",
  attributes: { "lab.request_id": "req-154fe55ddb864c5496875d841aff75a7", "lab.outcome": "succeeded", "input.value": "raw content" },
  status_code: "UNSET", events: [{ name: "raw event" }],
};
const child = {
  ...root, name: "agent.invoke", context: { ...root.context, span_id: "child" }, parent_id: "parent",
  attributes: { "lab.agent": "knowledge", "lab.attempt": 2, "error.type": "TimeoutError", "input.value": "raw content" },
  status_code: "ERROR",
};
const request = (params = {}) => new Request(`http://console.test/api/integrations/trace-history?${new URLSearchParams(params)}`);

test("history returns only the ten most recent root span summaries", async t => {
  const roots = [root, ...Array.from({ length: 11 }, (_, index) => ({
    ...root,
    context: { ...root.context, trace_id: (index + 1).toString(16).padStart(32, "0") },
    start_time: new Date(Date.parse(root.start_time) - (index + 1) * 1000).toISOString(),
  }))];
  const upstream = t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.match(url.pathname, /\/v1\/projects\/[^/]+\/spans$/);
    assert.equal(url.searchParams.get("parent_id"), "null");
    assert.equal(url.searchParams.get("sort"), "start_time");
    assert.equal(url.searchParams.get("order"), "desc");
    assert.equal(url.searchParams.get("limit"), "10");
    assert.equal(url.searchParams.has("cursor"), false);
    assert.equal(options.cache, "no-store");
    return Response.json({ data: roots, next_cursor: "older" });
  });
  const response = await GET(request());
  assert.equal(response.status, 200);
  const history = await response.json();
  assert.deepEqual(history.traces.map(trace => trace.traceId), roots.slice(0, 10).map(span => span.context.trace_id));
  assert.deepEqual(history.traces[0], {
    traceId, requestId: root.attributes["lab.request_id"], startedAt: root.start_time,
    durationMs: 19713, outcome: "succeeded",
  });
  assert.equal(history.nextCursor, null);
  assert.equal(upstream.mock.callCount(), 1);
});

test("a selected trace retains children and safe status fields across span pages", async t => {
  t.mock.method(globalThis, "fetch", async url => {
    assert.equal(url.searchParams.get("trace_id"), traceId);
    assert.equal(url.searchParams.get("order"), "asc");
    return url.searchParams.has("cursor")
      ? Response.json({ data: [child], next_cursor: null })
      : Response.json({ data: [root], next_cursor: "next" });
  });
  const response = await GET(request({ trace_id: traceId }));
  assert.equal(response.status, 200);
  const detail = await response.json();
  assert.equal(detail.spans.length, 2);
  assert.equal(detail.spans[1].parentId, "parent");
  assert.equal(detail.spans[1].agent, "knowledge");
  assert.equal(detail.spans[1].attempt, 2);
  assert.equal(detail.spans[1].errorType, "TimeoutError");
  assert.equal(detail.spans[1].outcome, "failed");
  assert.doesNotMatch(JSON.stringify(detail), /raw content|raw event|status_message/);
  assert.deepEqual(buildTraceRows(detail.spans.toReversed()).map(({ span, depth }) => [span.spanId, depth]),
    [["parent", 0], ["child", 1]]);
});

test("result receipt separates successful delivery from the failed execution result", async t => {
  const receipt = {
    ...child, name: "intent.receive_result", status_code: "UNSET",
    attributes: { "lab.outcome": "succeeded", "lab.handling_mode": "fixed_workflow", "lab.result_outcome": "failed" },
  };
  t.mock.method(globalThis, "fetch", async () => Response.json({ data: [root, receipt] }));
  const response = await GET(request({ trace_id: traceId }));
  assert.equal(response.status, 200);
  const { spans } = await response.json();
  assert.equal(spans[0].resultOutcome, null);
  assert.equal(spans[1].outcome, "succeeded");
  assert.equal(spans[1].resultOutcome, "failed");
  assert.equal(spans[1].handlingMode, "fixed_workflow");
});

test("intent trace exposes the decision reason and preserves reported model counts including zero", async t => {
  const analysis = {
    ...child, name: "intent.analyze", context: { ...child.context, span_id: "analysis" },
    attributes: { "lab.intent_reason": "用户询问知识概念", "llm.model_name": "unrelated" }, status_code: "UNSET",
  };
  const model = {
    ...child, name: "llm.intent", parent_id: "analysis", status_code: "UNSET",
    attributes: {
      "llm.model_name": "reported-model", "llm.token_count.prompt": 356, "llm.token_count.completion": 0,
      "llm.token_count.total": 356, "lab.intent_reason": "unrelated", "input.value": "raw content",
    },
  };
  const missing = { ...model, context: { ...model.context, span_id: "other" },
    attributes: { "llm.token_count.prompt": -1, "llm.token_count.completion": "3" } };
  t.mock.method(globalThis, "fetch", async () => Response.json({ data: [root, analysis, model, missing] }));
  const response = await GET(request({ trace_id: traceId }));
  const { spans } = await response.json();
  assert.equal(spans[0].intentReason, null);
  assert.equal(spans[1].intentReason, "用户询问知识概念");
  assert.equal(spans[1].model, null);
  assert.equal(spans[2].parentId, "analysis");
  assert.equal(spans[2].intentReason, null);
  assert.equal(spans[2].model, "reported-model");
  assert.deepEqual([spans[2].promptTokens, spans[2].completionTokens, spans[2].totalTokens], [356, 0, 356]);
  assert.deepEqual([spans[3].promptTokens, spans[3].completionTokens, spans[3].totalTokens], [null, null, null]);
  assert.doesNotMatch(JSON.stringify(spans), /raw content|unrelated/);
});

test("invalid IDs never contact Phoenix and a deleted or unavailable trace yields a clear status", async t => {
  const upstream = t.mock.method(globalThis, "fetch", async () => Response.json({ data: [], next_cursor: null }));
  for (const params of [{ trace_id: "../login" }, { trace_id: "0".repeat(32) }, { trace_id: traceId, cursor: "bad" }, { cursor: "older" }]) {
    assert.equal((await GET(request(params))).status, 400);
  }
  assert.equal(upstream.mock.callCount(), 0);
  assert.equal((await GET(request({ trace_id: traceId }))).status, 404);
  upstream.mock.mockImplementation(async () => Response.json({ data: null }, { status: 503 }));
  assert.equal((await GET(request())).status, 502);
});
