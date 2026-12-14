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

test("a confirmed business request and response light both directions", () => {
  assert.deepEqual(getFlowSignals(run, null, []), []);
  const [send] = getFlowSignals(run, null, [event("started")]);
  assert.deepEqual([send.from, send.to, send.direction], ["intent", "business", "send"]);
  const [sent, back] = getFlowSignals({ ...run, ...risResult, status: "succeeded" }, null, [event("started")]);
  assert.deepEqual(sent, send);
  assert.deepEqual([back.from, back.to, back.direction, back.delayMs], ["business", "intent", "return", 1600]);
  const fromTerminal = getFlowSignals({ ...run, ...risResult, status: "succeeded" }, null, []);
  assert.deepEqual(fromTerminal.map(({ direction }) => direction), ["send", "return"]);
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
  assert.deepEqual(getFlowSignals(run, null, [other]), []);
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

test("a completed tool activity alone cannot stand in for a business reply", () => {
  const failure = { ...run, ...risResult, status: "failed", results: {
    ris: [{ attempt: 1, result: { status: "failed", data: {}, error: "adapter failed" } }],
  } };
  assert.deepEqual(getFlowSignals(failure, null, [event("tool_completed")]), []);
});

test("local USRP activation stays in the execution tree without business layer arrows", () => {
  const dispatched = { ...run, handling_mode: "fixed_workflow", execution_targets: ["usrp"] };
  const routing = { ...dispatched, phase: "routing", execution_targets: [] };
  assert.deepEqual(getFlowSignals(routing, null, []), []);
  assert.deepEqual(getFlowSignals(dispatched, null, []), []);

  const activationFailure = {
    ...dispatched, status: "failed", phase: "completed",
    plan_history: [{ version: 1, tasks: [{ task_id: "scan", agent: "usrp" }] }],
    results: { scan: [{ attempt: 1, result: { status: "failed", data: { stage: "activation" } } }] },
  };
  const handoffEvent = event("started", {
    runId: "legacy-handoff", sourceAgentId: "intent", targetAgentId: "supervisor",
  });
  const orchestrationEvent = event("started", {
    runId: "legacy-business", sourceAgentId: "supervisor", targetAgentId: "usrp",
  });
  const activationEvent = event("failed", {
    agentId: "usrp", runId: id + ":scan:1", sourceAgentId: "usrp", targetAgentId: "intent",
  });
  assert.deepEqual(getFlowSignals(null, null, [handoffEvent], true), []);
  const signals = getFlowSignals(activationFailure, null, [handoffEvent, orchestrationEvent, activationEvent]);
  assert.deepEqual(signals, []);
});

test("an error returned by the business service has a reply arrow to the caller", () => {
  const failedReply = {
    ...run, ...risResult, status: "failed",
    results: { ris: [{ attempt: 1, result: { status: "failed", data: { response_received: true } } }] },
  };
  const signals = getFlowSignals(failedReply, null, [event("failed")]);
  assert.deepEqual(signals.map(({ from, to, direction }) => [from, to, direction]), [
    ["intent", "business", "send"], ["business", "intent", "return"],
  ]);
  const legacyRisReply = {
    ...failedReply,
    results: { ris: [{ attempt: 1, result: { status: "failed", data: {}, error: "ris_error" } }] },
  };
  assert.deepEqual(getFlowSignals(legacyRisReply, null, []), signals);
});

test("uncorrelated legacy knowledge returns cannot lead a newly submitted intent", () => {
  const response = event("completed", { runId: "knowledge-legacy", agentId: "rag",
    sourceAgentId: "rag", targetAgentId: "supervisor" });
  assert.deepEqual(getFlowSignals(null, null, [response], true), []);
  const recognizing = { ...run, phase: "recognizing", handling_mode: null, execution_targets: [] };
  assert.deepEqual(getFlowSignals(recognizing, null, [response], true), []);
});

test("a skipped knowledge lookup in a fixed workflow cannot borrow unrelated knowledge activity", () => {
  const knowledge = { task_id: "skill", agent: "knowledge" };
  const runWithSkippedSkill = {
    ...run, handling_mode: "fixed_workflow", execution_targets: ["usrp"], status: "failed", phase: "completed",
    plan_history: [{ version: 1, tasks: [knowledge, { task_id: "scan", agent: "usrp" }] }],
    task_statuses: { skill: "skipped", scan: "failed" },
    results: { scan: [{ attempt: 1, result: { status: "failed", data: { stage: "activation" } } }] },
  };
  const liveEvents = [
    event("started", { agentId: "rag", runId: "another-knowledge-request", sourceAgentId: "intent", targetAgentId: "rag" }),
    event("completed", { agentId: "rag", runId: "another-knowledge-request", sourceAgentId: "rag", targetAgentId: "intent" }),
  ];
  const signals = getFlowSignals(runWithSkippedSkill, null, liveEvents);
  assert.deepEqual(signals, []);
});

test("a fixed workflow draws knowledge send and return from its own lookup result", () => {
  const lookup = { task_id: "skill", agent: "knowledge" };
  const state = {
    ...run, handling_mode: "fixed_workflow", execution_targets: ["usrp"],
    status: "rejected", phase: "completed",
    plan_history: [{ version: 1, tasks: [lookup] }],
    task_statuses: { skill: "rejected" },
    results: { skill: [{ attempt: 1, result: { status: "rejected", data: {}, error: "usrp_skill_not_verified" } }] },
  };
  const live = event("completed", { agentId: "rag", runId: id + ":skill:1", sourceAgentId: "rag", targetAgentId: "intent" });
  const signals = getFlowSignals(state, null, [live]);
  assert.deepEqual(signals.map(({ from, to, direction, delayMs }) => [from, to, direction, delayMs]), [
    ["intent", "knowledge", "send", undefined], ["knowledge", "intent", "return", undefined],
  ]);
  assert.equal(signals[1].after, signals[0].id);
});

test("a registered scan waits for the knowledge reply, shows its bound device, and returns after the send", () => {
  const scan = { task_id: "scan", agent: "usrp", dependencies: ["skill"] };
  const selected = {
    ...run, handling_mode: "fixed_workflow", execution_targets: ["usrp"],
    plan_history: [{ version: 1, tasks: [{ task_id: "skill", agent: "knowledge" }, scan] }],
    task_statuses: { skill: "succeeded", scan: "running" },
    results: { skill: [{ attempt: 1, result: { status: "succeeded", data: {} } }] },
  };
  assert.deepEqual(getBusinessTasks([], selected), []);
  assert.equal(getFlowSignals(selected, null, []).some(signal => signal.to === "business"), false);
  const sending = { ...selected, business_invocations: [{ task_id: "scan", attempt: 1, device_id: "USRP-01" }] };
  const [, knowledgeReply, send] = getFlowSignals(sending, null, []);
  assert.deepEqual([send.from, send.to, send.after], ["intent", "business", knowledgeReply.id]);
  assert.deepEqual(getBusinessTasks([], sending, undefined, null, new Set()), []);
  assert.deepEqual(getBusinessTasks([], sending, undefined, null, new Set([knowledgeReply.id])), []);
  const arrived = new Set([send.id]);
  assert.deepEqual(getBusinessTasks([], sending, undefined, null, arrived).map(t => [t.task, t.hardware]),
    [["接收式频谱扫描", "USRP-01"]]);

  const finished = {
    ...sending, status: "failed", task_statuses: { skill: "succeeded", scan: "failed" },
    results: { ...sending.results, scan: [{ attempt: 1, result: { status: "failed", data: { response_received: true } } }] },
  };
  const [, , completedSend, reply] = getFlowSignals(finished, null, []);
  assert.equal(completedSend.id, send.id);
  assert.deepEqual([reply.from, reply.to, reply.direction, reply.after], ["business", "intent", "return", send.id]);
  assert.deepEqual(getBusinessTasks([], finished, undefined, null, arrived), []);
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
