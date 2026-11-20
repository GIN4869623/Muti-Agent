import { loadOrchestratorConfig } from "@/lib/integrations/orchestrator-config";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

async function forward(path: string, payload?: { request: string }) {
  const config = loadOrchestratorConfig();
  if (!config) return json({ detail: "编排服务尚未配置连接" }, 503);
  try {
    const response = await fetch(`${config.baseUrl}${path}`, {
      method: payload ? "POST" : "GET",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${config.token}` },
      ...(payload ? { body: JSON.stringify(payload) } : {}),
      cache: "no-store",
      signal: AbortSignal.timeout(payload ? config.timeoutMs : 5_000),
    });
    const data: unknown = await response.json();
    if (response.status === 401 || response.status === 403) return json({ detail: "编排服务连接认证失败，请检查服务端配置" }, 502);
    return json(data, response.status);
  } catch (error) {
    const timeout = error instanceof Error && ["TimeoutError", "AbortError"].includes(error.name);
    return json({ detail: timeout
      ? "等待编排服务超时，任务结果尚未确认，请先检查后端执行状态"
      : "暂时无法连接编排服务，请检查后端是否运行" }, timeout ? 504 : 502);
  }
}

export async function GET(request?: Request) {
  const requestId = request ? new URL(request.url).searchParams.get("request_id") : null;
  if (requestId !== null) {
    if (!/^req-[a-f0-9]{32}$/.test(requestId)) return json({ detail: "任务编号无效" }, 400);
    return forward(`/api/orchestrator/runs/${requestId}`);
  }
  return forward("/health");
}

export async function POST(request: Request) {
  if (request.headers.get("content-type")?.split(";")[0].trim() !== "application/json") {
    return json({ detail: "请使用 application/json" }, 415);
  }
  // Browser submissions must come from this console; the upstream token stays server-side.
  const origin = request.headers.get("origin");
  if (origin) {
    try {
      const url = new URL(origin);
      const host = request.headers.get("host") ?? new URL(request.url).host;
      if (!["http:", "https:"].includes(url.protocol) || url.host !== host) return json({ detail: "请求来源不匹配" }, 403);
    } catch { return json({ detail: "请求来源不匹配" }, 403); }
  }
  let payload: unknown;
  try { payload = await request.json(); }
  catch { return json({ detail: "请求必须是 JSON 对象" }, 400); }
  const message = payload && typeof payload === "object" && !Array.isArray(payload)
    ? (payload as Record<string, unknown>).request : undefined;
  if (typeof message !== "string" || !message.trim() || [...message.trim()].length > 2000) {
    return json({ detail: "请输入 1～2000 字符的任务" }, 400);
  }
  return forward("/api/orchestrator/runs", { request: message.trim() });
}
