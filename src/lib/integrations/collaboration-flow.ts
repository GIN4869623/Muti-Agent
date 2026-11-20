import type { AgentSdrActivityEvent } from "./agent-sdr";
import type { IntentRun } from "./intent";
import type { OrchestratorResult } from "./orchestrator";

export type FlowNode = "intent" | "orchestrator" | "network" | "knowledge" | "business";
export type FlowSignal = {
  id: string;
  from: FlowNode;
  to: FlowNode;
  direction: "send" | "return" | "trace" | "fault";
  delayMs?: number;
};

export type BusinessTask = {
  id: string;
  agent: string;
  task: string;
  tool?: string;
  hardware?: string;
};

const activePhases = new Set(["received", "routing", "started", "tool_started", "streaming"]);
const startPhases = new Set(["received", "started", "tool_started"]);
const replyPhases = new Set(["completed", "tool_completed"]);
const terminalPhases = new Set([...replyPhases, "failed"]);

function nodeFor(agent: string | undefined, knowledgePeer = false): FlowNode | undefined {
  switch (agent) {
    case "intent":
    case "intent-agent":
      return "intent";
    case "supervisor":
    case "orchestrator":
      return "orchestrator";
    case "rag":
    case "knowledge":
    case "knowledge-agent":
      return "knowledge";
    case "network":
    case "device_manager":
    case "network-agent":
      return "network";
    case "usrp":
      return knowledgePeer ? "network" : "business";
    case "ris":
    case "ris-agent":
    case "usrp-agent":
      return "business";
  }
}

const businessName = (agent: string) =>
  ["usrp", "usrp-agent"].includes(agent) ? "USRP 业务智能体"
    : ["ris", "ris-agent"].includes(agent) ? "RIS 业务智能体" : agent;

function deviceLabel(value: unknown): string | undefined {
  if (typeof value === "string" && value.trim()) return value.trim();
}

const requestForEvent = (event: AgentSdrActivityEvent) =>
  event.parentRunId?.match(/^req-[a-f0-9]{32}$/)?.[0] ??
  event.runId?.match(/^req-[a-f0-9]{32}(?=:|$)/)?.[0];

const routes = new Set([
  "intent:orchestrator", "intent:network", "intent:knowledge", "intent:business",
  "orchestrator:network", "orchestrator:knowledge", "orchestrator:business", "network:knowledge",
]);
const transferMs = 1600;

export function getOrchestrationSnapshot(
  intent: IntentRun | null, orchestration: OrchestratorResult | null,
): OrchestratorResult | null {
  if (!intent?.orchestration_request_id) return null;
  if (orchestration?.request_id === intent.orchestration_request_id &&
      (intent.status === "running" || orchestration.status !== "running")) {
    return orchestration;
  }
  return intent;
}

export function isDirectKnowledgeRun(intent: IntentRun | null): boolean {
  return intent?.handling_mode === "direct" && intent.execution_targets.includes("knowledge");
}

export function getFlowSignals(
  intent: IntentRun | null,
  orchestration: OrchestratorResult | null,
  events: AgentSdrActivityEvent[],
  intentPending = false,
  observedKnowledgeRequestId: string | null = null,
): FlowSignal[] {
  const signals = new Map<string, FlowSignal>();
  const knowledgeSignals: FlowSignal[] = [];
  const snapshot = getOrchestrationSnapshot(intent, orchestration) ?? intent;
  const caller = intent?.orchestration_request_id ? "orchestrator" : "intent";
  const trackingOrchestration = caller === "orchestrator" ||
    (intentPending && intent?.handling_mode === "orchestrated");
  const knowledgeDispatchObserved = intent !== null && intent.request_id === observedKnowledgeRequestId;
  const directKnowledge = knowledgeDispatchObserved || isDirectKnowledgeRun(intent);
  const awaitingRoute = intentPending && !intent?.execution_targets.length;

  const add = (from: FlowNode, to: FlowNode, direction: FlowSignal["direction"], id: string) => {
    const route = direction === "return" ? `${to}:${from}` : `${from}:${to}`;
    if (routes.has(route)) signals.set(route, { id, from, to, direction });
  };

  if (intent?.orchestration_request_id) {
    add("intent", "orchestrator", "send", `${intent.request_id}:handoff`);
  }

  if (intent?.status === "running" && intent.phase === "executing" && intent.handling_mode === "direct") {
    for (const agent of intent.execution_targets) {
      const to = nodeFor(agent);
      if (to) add("intent", to, "send", `${intent.request_id}:dispatch:${to}`);
    }
  } else if (intent?.status === "running" && knowledgeDispatchObserved) {
    add("intent", "knowledge", "send", `${intent.request_id}:dispatch:knowledge`);
  }

  if (snapshot) {
    const tasks = new Map(snapshot.plan_history.flatMap(plan =>
      plan.tasks.map(task => [task.task_id, task] as const)));
    for (const task of tasks.values()) {
      const to = nodeFor(task.agent);
      const attempts = snapshot.results[task.task_id] ?? [];
      const attempt = attempts.at(-1);
      const taskKey = `${snapshot.request_id}:${task.task_id}`;

      if (caller === "orchestrator" && to === "knowledge") {
        const send = (number: number) => {
          knowledgeSignals.push({ id: `${taskKey}:${number}:send`, from: caller, to, direction: "send" });
        };
        for (const completed of attempts) {
          if (completed.result.status === "succeeded" || completed.result.data?.response_received === true) {
            send(completed.attempt);
            knowledgeSignals.push({
              id: `${taskKey}:${completed.attempt}:return`, from: to, to: caller, direction: "return", delayMs: transferMs,
            });
          } else if (completed.result.status === "failed") {
            knowledgeSignals.push({ id: `${taskKey}:${completed.attempt}:fault`, from: caller, to, direction: "fault" });
          }
        }
        if (snapshot.status === "running" && snapshot.task_statuses[task.task_id] === "running") {
          send((attempt?.attempt ?? 0) + 1);
        }
        continue;
      }

      if (!to || !attempt) continue;
      const id = `${taskKey}:${attempt.attempt}:result`;
      if (attempt.result.status === "failed") {
        add(caller, to, "fault", id);
      } else if (attempt.result.status === "succeeded" || attempt.result.data?.response_received === true) {
        add(to, caller, "return", id);
      } else {
        add(caller, to, "trace", id);
      }
    }
  }

  // Live SSE has the actual direction when the sender supplies both peers. A
  // business event can also be attributed by its parent request or attempt ID.
  const liveSignals = new Map<string, FlowSignal>();
  for (const event of [...events].reverse()) {
    if (event.delivery !== "live" || !event.eventId) continue;
    const requestId = requestForEvent(event);
    if (intent && requestId && requestId !== intent.request_id) continue;
    const terminal = terminalPhases.has(event.phase);
    if (!terminal && !startPhases.has(event.phase)) continue;
    const knowledgePeer = nodeFor(event.agentId) === "knowledge";
    let from = nodeFor(event.sourceAgentId, knowledgePeer);
    let to = nodeFor(event.targetAgentId, knowledgePeer);
    if ((!from || !to) && intent && requestId === intent.request_id) {
      const agent = nodeFor(event.agentId);
      from = terminal ? agent : caller;
      to = terminal ? caller : agent;
    }
    if (!from || !to) continue;
    if (knowledgePeer && (awaitingRoute || directKnowledge)) {
      // This page uses its own intent run for the ordered direct-call animation.
      if (from === "intent" || to === "intent") continue;
      // Older publishers label uncorrelated knowledge calls as "supervisor".
      if (!requestId && (from === "orchestrator" || to === "orchestrator")) continue;
    }
    const route = terminal ? `${to}:${from}` : `${from}:${to}`;
    if (!routes.has(route)) continue;
    // The tracked run uses task-and-attempt IDs. The knowledge webhook has a
    // different ID; animating both sources would replay the same result.
    if (trackingOrchestration && route === "orchestrator:knowledge") continue;
    const direction = event.phase === "failed" ? "fault" : terminal ? "return" : "send";
    const id = `${event.runId ?? event.eventId}:${route}:${direction}`;
    liveSignals.set(route, direction === "fault" ? { id, from: to, to: from, direction } : { id, from, to, direction });
  }

  for (const [route, signal] of liveSignals) {
    // A final result takes precedence over activity emitted during the run.
    const final = signals.get(route)?.direction;
    if ((final === "return" || final === "fault") && final !== signal.direction) continue;
    signals.set(route, signal);
  }
  const knowledgeReturn = signals.get("intent:knowledge");
  if (intent && directKnowledge && !knowledgeDispatchObserved && knowledgeReturn?.direction === "return") {
    // A terminal first poll needs to play both directions in order.
    signals.set("intent:knowledge", { ...knowledgeReturn, delayMs: transferMs });
    return [{
      id: `${intent.request_id}:dispatch:knowledge`,
      from: "intent", to: "knowledge", direction: "send",
    }, ...signals.values(), ...knowledgeSignals];
  }
  return [...signals.values(), ...knowledgeSignals];
}

export function getBusinessTasks(
  events: AgentSdrActivityEvent[],
  intent: IntentRun | null,
  usrpLocation?: string,
): BusinessTask[] {
  const seen = new Set<string>();
  const tasks: BusinessTask[] = [];
  for (const event of events) {
    const node = nodeFor(event.agentId);
    if (node && node !== "business") continue;
    if (!terminalPhases.has(event.phase) && !activePhases.has(event.phase)) continue;
    const id = `${event.agentId}:${event.runId || event.toolName || ""}`;
    if (seen.has(id)) continue;
    seen.add(id);
    if (!activePhases.has(event.phase)) continue;
    if (intent && intent.status !== "running" && requestForEvent(event) === intent.request_id) continue;
    const hardware = deviceLabel(event.args?.device_id) ??
      (["usrp", "usrp-agent"].includes(event.agentId) ? usrpLocation : undefined);
    tasks.push({
      id,
      agent: businessName(event.agentId),
      task: event.task?.trim() || event.toolName?.trim() || event.request?.trim() || "处理业务请求",
      tool: event.toolName?.trim(),
      hardware,
    });
  }

  if (intent?.status === "running" && intent.phase === "executing" && intent.handling_mode === "direct") {
    for (const agent of intent.execution_targets) {
      // RIS exposes a live response stream. USRP may be a fake adapter on the
      // intent service, so its hardware node only appears on an activity event.
      if (agent !== "ris" || tasks.some(task => task.agent === businessName(agent))) continue;
      tasks.push({
        id: `${intent.request_id}:${agent}`,
        agent: businessName(agent),
        task: intent.user_request,
      });
    }
  }
  return tasks.slice(0, 6);
}
