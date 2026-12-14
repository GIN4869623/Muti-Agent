import type { HandlingMode, IntentAnalysis } from "./intent";

export type OrchestratorRuntime = {
  planner: string;
  parameter_policy: string;
  agents: Record<string, string>;
  intent_service?: string;
};

export type OrchestratorHealth = {
  status: "ok";
  busy: boolean;
  runtime: OrchestratorRuntime;
};

export type OrchestratorTask = {
  task_id: string;
  agent: string;
  description: string;
  dependencies: string[];
  capability: string;
};

export type OrchestratorResult = {
  request_id: string;
  user_request: string;
  status: string;
  final_answer: string;
  error: string | null;
  intent?: IntentAnalysis | null;
  handling_mode?: HandlingMode | null;
  clarification_questions?: string[];
  plan_history: Array<{ version: number; tasks: OrchestratorTask[] }>;
  task_statuses: Record<string, string>;
  business_invocations?: Array<{ task_id: string; attempt: number; device_id: string }>;
  results: Record<string, Array<{
    attempt: number;
    result: { status: string; summary: string; data: Record<string, unknown>; error: string | null };
  }>>;
  reviews: Array<{ action: string; reason: string }>;
  runtime: OrchestratorRuntime;
};

export const orchestratorStatusNames: Record<string, string> = {
  running: "执行中", succeeded: "执行成功", failed: "执行失败",
  rejected: "拒绝执行", unknown: "状态未知", needs_clarification: "需要补充信息",
  unsupported: "暂不支持", pending: "等待执行", skipped: "已跳过",
};

export const orchestratorAgentNames: Record<string, string> = {
  knowledge: "知识智能体", device_manager: "网络监管智能体", usrp: "USRP 智能体", ris: "RIS 智能体",
};
