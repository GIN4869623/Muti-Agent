import { loadIntentConfig } from "@/lib/integrations/intent-config";
import { loadOrchestratorConfig } from "@/lib/integrations/orchestrator-config";
import { isModelSettings } from "@/lib/integrations/model-settings";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const json = (data: unknown, status = 200) => Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
async function forward(request: Request, payload?: { provider: string }) {
  const service = new URL(request.url).searchParams.get("service");
  if (service !== "intent" && service !== "orchestrator") return json({ detail: "未知模型调用位置" }, 400);
  const config = service === "intent" ? loadIntentConfig() : loadOrchestratorConfig();
  if (!config) return json({ detail: "对应模型服务尚未配置连接" }, 503);
  try {
    const response = await fetch(`${config.baseUrl}/api/model`, {
      method: payload ? "POST" : "GET", cache: "no-store", signal: AbortSignal.timeout(10_000),
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${config.token}` },
      ...(payload ? { body: JSON.stringify(payload) } : {}),
    });
    if ([401, 403].includes(response.status)) return json({ detail: "模型服务连接认证失败" }, 502);
    const data: unknown = await response.json();
    if (response.ok && !isModelSettings(data)) return json({ detail: "模型服务返回的数据无效" }, 502);
    if (isModelSettings(data)) return json({ provider: data.provider, model: data.model,
      providers: data.providers.map(p => ({ id: p.id, label: p.label, model: p.model, configured: p.configured, detail: p.detail })) }, response.status);
    const detail = data && typeof data === "object" && "detail" in data && typeof data.detail === "string" ? data.detail : "模型切换失败";
    return json({ detail }, response.status);
  } catch {
    return json({ detail: "暂时无法连接模型服务，请稍后重试" }, 502);
  }
}
export async function GET(request: Request) { return forward(request); }
export async function POST(request: Request) {
  if (request.headers.get("content-type")?.split(";")[0].trim() !== "application/json") return json({ detail: "请使用 application/json" }, 415);
  const origin = request.headers.get("origin");
  if (origin) {
    try {
      const url = new URL(origin);
      if (!["http:", "https:"].includes(url.protocol) || url.host !== (request.headers.get("host") ?? new URL(request.url).host)) return json({ detail: "请求来源不匹配" }, 403);
    } catch { return json({ detail: "请求来源不匹配" }, 403); }
  }
  let payload: unknown;
  try { payload = await request.json(); } catch { return json({ detail: "请求必须是 JSON 对象" }, 400); }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return json({ detail: "请选择模型路径" }, 400);
  const provider = (payload as Record<string, unknown>).provider;
  if (Object.keys(payload).length !== 1 || typeof provider !== "string" || !["ollama", "deepseek"].includes(provider)) return json({ detail: "只能选择本地 Ollama 或云端 DeepSeek" }, 400);
  return forward(request, { provider });
}
