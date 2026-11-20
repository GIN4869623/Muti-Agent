import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import ts from "typescript";

const source = readFileSync(new URL("../src/lib/integrations/collaboration-flow.ts", import.meta.url), "utf8");
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText;
const { getFlowSignals, getBusinessTasks, getOrchestrationSnapshot } = await import(`data:text/javascript;base64,${Buffer.from(compiled).toString("base64")}`);

const id = "req-" + "a".repeat(32);
const run = {
  request_id: id, user_request: "业务 A", status: "running", phase: "executing",
  handling_mode: "direct", execution_targets: ["ris"],
  orchestration_request_id: null, plan_history: [], results: {}, task_statuses: {},
};
const handoff = { ...run, phase: "orchestrating", handling_mode: "orchestrated", orchestration_request_id: id };
const event = (phase, extra = {}) => ({
  type: "agent.activity", delivery: "live", agentId: "ris-agent", runId: id + ":ris:1",
  eventId: phase, phase, task: "RIS 查询", ...extra,
});
const risResult = {
  plan_history: [{ version: 1, tasks: [{ task_id: "ris", agent: "ris" }] }],
  results: { ris: [{ attempt: 1, result: { status: "succeeded", data: { response_received: true } } }] },
};

test("a direct dispatch lights the outbound business link and the confirmed result reverses it", () => {
  const [send] = getFlowSignals(run, null, []);
  assert.deepEqual([send.from, send.to, send.direction], ["intent", "business", "send"]);
  const [back] = getFlowSignals({ ...run, ...risResult, status: "succeeded" }, null, [event("started")]);
  assert.deepEqual([back.from, back.to, back.direction], ["business", "intent", "return"]);
});

test("a tracked handoff waits for its own knowledge task state", () => {
  const initial = getFlowSignals(handoff, null, []);
  assert.equal(initial.length, 1);
  assert.deepEqual([initial[0].from, initial[0].to], ["intent", "orchestrator"]);

  const knowledgeReply = event("completed", {
    runId: "knowledge-1", agentId: "rag", sourceAgentId: "rag", targetAgentId: "supervisor",
  });
  assert.deepEqual(getFlowSignals(handoff, null, [knowledgeReply]), initial);
  assert.deepEqual(getFlowSignals(null, null, [knowledgeReply]).map(s => [s.from, s.to, s.direction]),
    [["knowledge", "orchestrator", "return"]]);
});

test("two orchestrated knowledge tasks have separate stable sends and one delayed return each", () => {
  const first = { task_id: "first", agent: "knowledge" };
  const second = { task_id: "second", agent: "knowledge" };
  const initial = { ...handoff, plan_history: [{ version: 1, tasks: [first] }],
    task_statuses: { first: "running" } };
  const knowledge = (signals) => signals.filter(s => s.from === "knowledge" || s.to === "knowledge");
  const [sendFirst] = knowledge(getFlowSignals(handoff, initial, []));
  assert.deepEqual([sendFirst.from, sendFirst.to, sendFirst.direction], ["orchestrator", "knowledge", "send"]);

  const result = { attempt: 1, result: { status: "succeeded", data: {} } };
  const next = { ...initial, plan_history: [...initial.plan_history, { version: 2, tasks: [first, second] }],
    task_statuses: { first: "succeeded", second: "running" }, results: { first: [result] } };
  const webhook = event("completed", { runId: "knowledge-webhook", agentId: "rag",
    sourceAgentId: "rag", targetAgentId: "supervisor" });
  const [firstSend, firstReturn, sendSecond] = knowledge(getFlowSignals(handoff, next, [webhook]));
  assert.deepEqual(firstSend, sendFirst);
  assert.deepEqual([firstReturn.from, firstReturn.to, firstReturn.delayMs], ["knowledge", "orchestrator", 1600]);
  assert.deepEqual([sendSecond.from, sendSecond.to], ["orchestrator", "knowledge"]);
  assert.notEqual(sendSecond.id, sendFirst.id);

  const final = { ...next, status: "succeeded", task_statuses: { first: "succeeded", second: "succeeded" },
    results: { first: [result], second: [result] } };
  const finalSignals = knowledge(getFlowSignals(final, next, [webhook]));
  assert.deepEqual(finalSignals.slice(0, 3), [sendFirst, firstReturn, sendSecond]);
  assert.equal(finalSignals.length, 4);
  assert.deepEqual(finalSignals.map(({ direction }) => direction), ["send", "return", "send", "return"]);
  assert.equal(getOrchestrationSnapshot(final, next), final);
  assert.equal(getOrchestrationSnapshot(handoff, { ...next, request_id: "different" }), handoff);
});

test("SSE replays, different request IDs, and timeouts cannot produce a successful return", () => {
  assert.deepEqual(getFlowSignals(null, null, [event("started", {
    delivery: "replay", sourceAgentId: "intent", targetAgentId: "ris-agent",
  })]), []);
  const other = event("completed", { runId: "req-" + "b".repeat(32) + ":ris:1" });
  const [send] = getFlowSignals(run, null, [other]);
  assert.equal(send.direction, "send");
  const [failure] = getFlowSignals(run, null, [event("failed")]);
  assert.equal(failure.direction, "fault");
});

test("support agents stay out of the business layer and finished business nodes exit", () => {
  const support = event("started", { agentId: "device_manager" });
  const start = event("started", { args: { device_id: "RIS-7" }, detail: "This is not a task description" });
  const [business] = getBusinessTasks([support, start], run);
  assert.deepEqual([business.agent, business.task, business.hardware], ["RIS 业务智能体", "RIS 查询", "RIS-7"]);
  assert.deepEqual(getBusinessTasks([event("completed"), support, start], { ...run, status: "succeeded" }), []);
  assert.deepEqual(getBusinessTasks([start], { ...run, status: "succeeded" }), []);
});

test("a simulated USRP dispatch does not create a hardware execution node", () => {
  assert.deepEqual(getBusinessTasks([], { ...run, execution_targets: ["usrp"] }), []);
});

test("the legacy knowledge sender cannot add a second route to a direct knowledge call", () => {
  const directKnowledge = { ...run, execution_targets: ["knowledge"] };
  const outgoing = event("received", { runId: "knowledge-1", agentId: "rag",
    sourceAgentId: "supervisor", targetAgentId: "rag" });
  const signals = getFlowSignals(directKnowledge, null, [outgoing]);
  assert.deepEqual(signals.map(s => [s.from, s.to]), [["intent", "knowledge"]]);
});

test("an explicit task failure stays an error route even if an earlier activity looked successful", () => {
  const failure = { ...run, ...risResult, status: "failed", results: {
    ris: [{ attempt: 1, result: { status: "failed", data: {}, error: "adapter failed" } }],
  } };
  const [signal] = getFlowSignals(failure, null, [event("tool_completed")]);
  assert.deepEqual([signal.from, signal.to, signal.direction], ["intent", "business", "fault"]);
});

test("uncorrelated legacy knowledge returns cannot lead a newly submitted intent", () => {
  const response = event("completed", { runId: "knowledge-legacy", agentId: "rag",
    sourceAgentId: "rag", targetAgentId: "supervisor" });
  assert.deepEqual(getFlowSignals(null, null, [response], true), []);
  const recognizing = { ...run, phase: "recognizing", handling_mode: null, execution_targets: [] };
  assert.deepEqual(getFlowSignals(recognizing, null, [response], true), []);
});

test("a terminal first poll still plays intention to knowledge before knowledge to intention", () => {
  const directKnowledge = { ...run, execution_targets: ["knowledge"] };
  const [dispatch] = getFlowSignals(directKnowledge, null, [], true);
  const state = {
    ...directKnowledge, status: "succeeded",
    plan_history: [{ version: 1, tasks: [{ task_id: "answer", agent: "knowledge" }] }],
    results: { answer: [{ attempt: 1, result: { status: "succeeded", data: { knowledge: "answer" } } }] },
  };
  const observed = event("completed", { runId: "knowledge-webhook", agentId: "rag",
    sourceAgentId: "rag", targetAgentId: "intent" });
  const signals = getFlowSignals(state, null, [observed]);
  assert.equal(signals.length, 2);
  assert.deepEqual(signals.find(signal => signal.direction === "send"), dispatch);
  const reply = signals.find(signal => signal.direction === "return");
  assert.deepEqual([reply.from, reply.to, reply.delayMs], ["knowledge", "intent", 1600]);
});

test("a direct knowledge dispatch observed during execution is not replayed at completion", () => {
  const directKnowledge = { ...run, execution_targets: ["knowledge"] };
  const [dispatch] = getFlowSignals(directKnowledge, null, [], true, id);
  const interim = { ...directKnowledge, phase: "recognizing", handling_mode: null, execution_targets: [] };
  assert.deepEqual(getFlowSignals(interim, null, [], true, id), [dispatch]);

  const finished = {
    ...directKnowledge, status: "succeeded", phase: "completed",
    plan_history: [{ version: 1, tasks: [{ task_id: "answer", agent: "knowledge" }] }],
    results: { answer: [{ attempt: 1, result: { status: "succeeded", data: { knowledge: "answer" } } }] },
  };
  const start = event("started", { runId: "knowledge-webhook", agentId: "rag",
    sourceAgentId: "intent", targetAgentId: "rag" });
  const reply = event("completed", { runId: "knowledge-webhook", agentId: "rag",
    sourceAgentId: "rag", targetAgentId: "intent" });
  const signals = getFlowSignals(finished, null, [reply, start], false, id);
  assert.deepEqual(signals.map(s => [s.from, s.to, s.direction, s.delayMs]),
    [["knowledge", "intent", "return", undefined]]);
});
