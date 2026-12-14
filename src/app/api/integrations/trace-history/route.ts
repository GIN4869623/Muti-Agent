import { isTraceId, traceOutcomeLabels, type TraceDetail, type TraceHistory, type TraceOutcome, type TraceSpan } from "@/lib/integrations/trace-history";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const historyLimit = 10;

const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

const object = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
const text = (value: unknown) => typeof value === "string" && value.length > 0 ? value : null;
const tokenCount = (value: unknown) =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
const traceOutcome = (value: unknown): TraceOutcome | null =>
  typeof value === "string" && Object.hasOwn(traceOutcomeLabels, value) ? value as TraceOutcome : null;

function spanFromPhoenix(value: unknown): TraceSpan {
  const row = object(value);
  const context = object(row?.context);
  const traceId = context?.trace_id;
  const spanId = text(context?.span_id);
  const name = text(row?.name);
  const startedAt = text(row?.start_time);
  if (!row || !isTraceId(traceId) || !spanId || !name || !startedAt || !Number.isFinite(Date.parse(startedAt))) {
    throw new Error("Invalid Phoenix span");
  }
  const endedAt = text(row.end_time);
  const end = endedAt ? Date.parse(endedAt) : NaN;
  const attributes = object(row.attributes) ?? {};
  const attempt = attributes["lab.attempt"];
  return {
    traceId, spanId, name, startedAt,
    parentId: text(row.parent_id),
    durationMs: Number.isFinite(end) ? Math.max(0, end - Date.parse(startedAt)) : null,
    outcome: traceOutcome(attributes["lab.outcome"]) ??
      (row.status_code === "ERROR" ? "failed" : row.status_code === "OK" ? "succeeded" : null),
    requestId: text(attributes["lab.request_id"]),
    agent: text(attributes["lab.agent"]),
    attempt: typeof attempt === "number" && Number.isSafeInteger(attempt) ? attempt : null,
    intentType: text(attributes["lab.intent_type"]),
    intentReason: name === "intent.analyze" ? text(attributes["lab.intent_reason"]) : null,
    model: name === "llm.intent" ? text(attributes["llm.model_name"]) : null,
    promptTokens: name === "llm.intent" ? tokenCount(attributes["llm.token_count.prompt"]) : null,
    completionTokens: name === "llm.intent" ? tokenCount(attributes["llm.token_count.completion"]) : null,
    totalTokens: name === "llm.intent" ? tokenCount(attributes["llm.token_count.total"]) : null,
    handlingMode: text(attributes["lab.handling_mode"]),
    resultOutcome: traceOutcome(attributes["lab.result_outcome"]),
    errorType: text(attributes["error.type"]),
  };
}

async function loadSpans(url: URL, signal: AbortSignal) {
  const response = await fetch(url, { cache: "no-store", redirect: "error", signal });
  if (!response.ok) throw new Error("Phoenix request failed");
  const body = object(await response.json());
  if (!Array.isArray(body?.data)) throw new Error("Invalid Phoenix response");
  return { spans: body.data.map(spanFromPhoenix), cursor: text(body.next_cursor) };
}

export async function GET(request: Request) {
  const input = new URL(request.url).searchParams;
  const traceId = input.get("trace_id");
  if ((traceId !== null && !isTraceId(traceId)) || input.has("cursor")) {
    return json({ detail: "执行轨迹查询参数无效。" }, 400);
  }

  try {
    const origin = process.env.NEXT_PUBLIC_PHOENIX_BASE_URL?.trim() || "http://192.168.1.103:6006";
    const project = process.env.NEXT_PUBLIC_PHOENIX_PROJECT_ID?.trim() || "multi-agent-lab";
    const url = new URL(`/v1/projects/${encodeURIComponent(project)}/spans`, origin);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) throw new Error("Invalid Phoenix URL");

    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(8000)]);
    url.searchParams.set("sort", "start_time");
    if (traceId === null) {
      url.searchParams.set("parent_id", "null");
      url.searchParams.set("order", "desc");
      url.searchParams.set("limit", String(historyLimit));
      const page = await loadSpans(url, signal);
      const traces = page.spans.slice(0, historyLimit).map(({ traceId, requestId, startedAt, durationMs, outcome }) =>
        ({ traceId, requestId, startedAt, durationMs, outcome }));
      return json({ traces, nextCursor: null } satisfies TraceHistory);
    }

    url.searchParams.set("trace_id", traceId);
    url.searchParams.set("order", "asc");
    url.searchParams.set("limit", "1000");
    const spans: TraceSpan[] = [];
    const seenCursors = new Set<string>();
    while (true) {
      const page = await loadSpans(url, signal);
      if (page.spans.some(span => span.traceId !== traceId)) throw new Error("Mismatched trace id");
      spans.push(...page.spans);
      if (!page.cursor) break;
      if (seenCursors.has(page.cursor)) throw new Error("Repeated Phoenix cursor");
      seenCursors.add(page.cursor);
      url.searchParams.set("cursor", page.cursor);
    }
    return spans.length ? json({ spans } satisfies TraceDetail) : json({ detail: "找不到这条执行轨迹。" }, 404);
  } catch {
    return json({ detail: "暂时无法读取执行轨迹，请稍后重试。" }, 502);
  }
}
