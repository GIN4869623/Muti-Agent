export const traceOutcomeLabels = {
  succeeded: "成功",
  failed: "失败",
  rejected: "已拒绝",
  unknown: "结果未知",
  needs_clarification: "待补充",
  unsupported: "暂不支持",
};

export type TraceOutcome = keyof typeof traceOutcomeLabels;

export type TraceSummary = {
  traceId: string;
  requestId: string | null;
  startedAt: string;
  durationMs: number | null;
  outcome: TraceOutcome | null;
};

export type TraceSpan = TraceSummary & {
  spanId: string;
  parentId: string | null;
  name: string;
  agent: string | null;
  attempt: number | null;
  intentType: string | null;
  intentReason: string | null;
  model: string | null;
  promptTokens: number | null;
  completionTokens: number | null;
  totalTokens: number | null;
  handlingMode: string | null;
  resultOutcome: TraceOutcome | null;
  errorType: string | null;
};

export type TraceHistory = {
  traces: TraceSummary[];
  nextCursor: string | null;
};

export type TraceDetail = {
  spans: TraceSpan[];
};

export function isTraceId(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{32}$/.test(value) && !/^0+$/.test(value);
}

export function buildTraceRows(spans: TraceSpan[]): { span: TraceSpan; depth: number }[] {
  const byId = new Map(spans.map(span => [span.spanId, span]));
  const children = new Map<string | null, TraceSpan[]>();
  for (const span of byId.values()) {
    const parent = span.parentId !== span.spanId && span.parentId && byId.has(span.parentId)
      ? span.parentId : null;
    const siblings = children.get(parent) ?? [];
    siblings.push(span);
    children.set(parent, siblings);
  }
  const rows: { span: TraceSpan; depth: number }[] = [];
  const visited = new Set<string>();
  function visit(span: TraceSpan, depth: number) {
    if (visited.has(span.spanId)) return;
    visited.add(span.spanId);
    rows.push({ span, depth });
    for (const child of children.get(span.spanId) ?? []) visit(child, depth + 1);
  }
  for (const root of children.get(null) ?? []) visit(root, 0);
  for (const span of byId.values()) visit(span, 0);
  return rows;
}
