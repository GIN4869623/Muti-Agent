import { loadIntentConfig } from "@/lib/integrations/intent-config";
import { isIntentHealth, isIntentRun, isIntentSubmission } from "@/lib/integrations/intent";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

async function forward(path: string, message?: string) {
  const config = loadIntentConfig();
  if (!config) return json({ detail: "意图识别服务尚未配置连接" }, 503);
  try {
    const response = await fetch(`${config.baseUrl}${path}`, {
      method: message === undefined ? "GET" : "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${config.token}` },
      ...(message === undefined ? {} : { body: JSON.stringify({ request: message }) }),
      cache: "no-store",
      signal: AbortSignal.timeout(config.timeoutMs),
    });
    const data: unknown = await response.json();
    if (response.status === 401 || response.status === 403) {
      return json({ detail: "意图识别服务连接认证失败，请检查服务端配置" }, 502);
    }
    const valid = path === "/health" ? isIntentHealth(data)
      : message === undefined ? isIntentRun(data) : response.status === 202 && isIntentSubmission(data);
    if (response.ok && !valid) {
      return json({ detail: "意图识别服务返回的数据不完整，请检查服务地址与版本" }, 502);
    }
    return json(data, response.status);
  } catch (error) {
    const timeout = error instanceof Error && ["TimeoutError", "AbortError"].includes(error.name);
    return json({ detail: timeout
      ? "等待意图服务超时，请先检查请求状态，勿重复提交"
      : "暂时无法连接意图识别服务，请检查后端是否运行" }, timeout ? 504 : 502);
  }
}

export async function GET(request?: Request) {
  const id = request ? new URL(request.url).searchParams.get("request_id") : null;
  if (id !== null) {
    if (!/^req-[a-f0-9]{32}$/.test(id)) return json({ detail: "请求编号无效" }, 400);
    return forward(`/api/intent/runs/${id}`);
  }
  return forward("/health");
}

export async function POST(request: Request) {
  if (request.headers.get("content-type")?.split(";")[0].trim() !== "application/json") {
    return json({ detail: "请使用 application/json" }, 415);
  }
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
    return json({ detail: "请输入 1～2000 字符的请求" }, 400);
  }
  return forward("/api/intent/runs", message.trim());
}
