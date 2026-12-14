import type { OrchestratorResult } from "./orchestrator";

export const handlingModeNames = {
  direct: "直接调用",
  fixed_workflow: "智能体协作",
  orchestrated: "动态编排",
};

export const intentTypeNames = {
  knowledge_query: "知识问答",
  device_query: "设备查询",
  hardware_execution: "硬件操作",
  unsupported: "暂不支持",
};

export const executionModeNames = {
  informational: "信息咨询",
  read_only: "只读查询",
  physical: "实际设备操作",
};

export type HandlingMode = keyof typeof handlingModeNames;

export type IntentAnalysis = {
  handling_mode: HandlingMode;
  intent_type: keyof typeof intentTypeNames;
  domain: string;
  target_type: string | null;
  action: string;
  execution_mode: keyof typeof executionModeNames;
  required_capabilities: string[];
  provided_parameters: Record<string, unknown>;
  missing_parameters: string[];
  needs_clarification: boolean;
  evidence: string;
  reason: string;
};

export type IntentResult = {
  request_id: string;
  intent: IntentAnalysis;
  parameter_policy: "strict";
};

export type IntentHealth = {
  status: "ok";
  service: "intent";
  busy: boolean;
};

const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const strings = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every(item => typeof item === "string");

export function isIntentAnalysis(value: unknown): value is IntentAnalysis {
  if (!object(value)) return false;
  return typeof value.handling_mode === "string" && Object.hasOwn(handlingModeNames, value.handling_mode)
    && typeof value.intent_type === "string" && Object.hasOwn(intentTypeNames, value.intent_type)
    && typeof value.execution_mode === "string" && Object.hasOwn(executionModeNames, value.execution_mode)
    && ["domain", "action", "evidence", "reason"].every(key => typeof value[key] === "string")
    && (value.target_type === null || typeof value.target_type === "string")
    && strings(value.required_capabilities) && strings(value.missing_parameters)
    && object(value.provided_parameters) && typeof value.needs_clarification === "boolean";
}

export function isIntentHealth(value: unknown): value is IntentHealth {
  return object(value) && value.status === "ok" && value.service === "intent" && typeof value.busy === "boolean";
}

export function isIntentResult(value: unknown): value is IntentResult {
  return object(value) && typeof value.request_id === "string" && !!value.request_id.trim()
    && value.parameter_policy === "strict" && isIntentAnalysis(value.intent);
}

export const intentPhaseNames = {
  recognizing: "正在识别意图",
  routing: "正在选择调用目标",
  executing: "正在调用业务智能体",
  dispatching: "正在转交编排服务",
  orchestrating: "编排服务正在处理",
  completed: "请求已处理",
  failed: "请求处理失败",
};

export type IntentRun = OrchestratorResult & {
  intent: IntentAnalysis | null;
  phase: keyof typeof intentPhaseNames;
  execution_targets: string[];
  orchestration_request_id: string | null;
  trace_id?: string | null;
};

export type ForwardedRun = { request_id: string; request: string };

export function isIntentSubmission(value: unknown): value is { request_id: string; status: "running" } {
  return object(value) && typeof value.request_id === "string" && /^req-[a-f0-9]{32}$/.test(value.request_id)
    && value.status === "running";
}

export function isIntentRun(value: unknown): value is IntentRun {
  return object(value) && typeof value.request_id === "string" && /^req-[a-f0-9]{32}$/.test(value.request_id)
    && typeof value.user_request === "string" && typeof value.status === "string"
    && ["running", "succeeded", "failed", "rejected", "unknown", "needs_clarification", "unsupported"].includes(value.status)
    && typeof value.phase === "string" && Object.hasOwn(intentPhaseNames, value.phase)
    && (value.intent === null || isIntentAnalysis(value.intent))
    && (value.handling_mode === null || typeof value.handling_mode === "string" && Object.hasOwn(handlingModeNames, value.handling_mode))
    && strings(value.execution_targets) && strings(value.clarification_questions)
    && (value.orchestration_request_id === null || value.orchestration_request_id === value.request_id)
    && Array.isArray(value.plan_history) && object(value.task_statuses) && object(value.results) && Array.isArray(value.reviews)
    && typeof value.final_answer === "string" && (value.error === null || typeof value.error === "string");
}
