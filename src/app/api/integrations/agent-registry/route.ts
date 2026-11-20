import { readFile } from "node:fs/promises";
import { request as httpsRequest } from "node:https";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BYTES = 64 * 1024;
const json = (value: unknown, status = 200) =>
  Response.json(value, { status, headers: { "Cache-Control": "no-store" } });

async function loadConfig() {
  try {
    const settingsPath = process.env.AGENT_REGISTRY_CONFIG || join(homedir(), ".config", "agent-registry", "frontend.json");
    const data: { url?: unknown } = JSON.parse(await readFile(settingsPath, "utf8"));
    if (typeof data.url !== "string") return null;
    const url = new URL(data.url);
    if (url.protocol !== "https:" || url.username || url.password || url.pathname !== "/" || url.search || url.hash) return null;
    const directory = dirname(settingsPath);
    const [ca, cert, key] = await Promise.all(["server.crt", "client.crt", "client.key"].map(name => readFile(join(directory, name))));
    return { baseUrl: url.origin, ca, cert, key };
  } catch {
    return null;
  }
}

type Backend = NonNullable<Awaited<ReturnType<typeof loadConfig>>>;

function sendToRegistry(config: Backend, path: string, method: string, body?: ArrayBuffer) {
  return new Promise<{ status: number; data: unknown }>((resolve, reject) => {
    const request = httpsRequest(`${config.baseUrl}${path}`, {
      method, ca: config.ca, cert: config.cert, key: config.key, agent: false,
      signal: AbortSignal.timeout(8_000),
      headers: body ? { "Content-Type": "application/json", "Content-Length": body.byteLength } : {},
    }, response => {
      const chunks: Buffer[] = [];
      response.on("data", (chunk: Buffer) => chunks.push(chunk));
      response.on("error", reject);
      response.on("end", () => {
        try { resolve({ status: response.statusCode ?? 502, data: JSON.parse(Buffer.concat(chunks).toString("utf8")) }); }
        catch (error) { reject(error); }
      });
    });
    request.on("error", reject);
    request.end(body ? Buffer.from(body) : undefined);
  });
}

function sameOrigin(request: Request) {
  if (request.headers.get("sec-fetch-site") === "cross-site") return false;
  const origin = request.headers.get("origin");
  if (!origin) return true;
  try {
    const url = new URL(origin);
    return ["http:", "https:"].includes(url.protocol) &&
      url.host === (request.headers.get("host") ?? new URL(request.url).host);
  } catch {
    return false;
  }
}

async function forward(request: Request, method: "GET" | "POST" | "PUT") {
  const id = new URL(request.url).searchParams.get("id");
  if ((id !== null && !/^[a-z][a-z0-9_]*$/.test(id)) || (method === "PUT" && id === null) || (method === "POST" && id !== null)) {
    return json({ detail: "Agent ID 或请求路径无效" }, 400);
  }
  let body: ArrayBuffer | undefined;
  if (method !== "GET") {
    if (!sameOrigin(request)) return json({ detail: "请求来源不匹配" }, 403);
    if (request.headers.get("content-type")?.split(";")[0].trim() !== "application/json") {
      return json({ detail: "请使用 application/json" }, 415);
    }
    if (Number(request.headers.get("content-length")) > MAX_BYTES) return json({ detail: "单条 Agent 记录不能超过 64 KB" }, 413);
    try { body = await request.arrayBuffer(); }
    catch { return json({ detail: "无法读取提交内容" }, 400); }
    if (body.byteLength > MAX_BYTES) return json({ detail: "单条 Agent 记录不能超过 64 KB" }, 413);
  }

  const config = await loadConfig();
  if (!config) return json({ detail: "Agent 仓库连接尚未配置" }, 503);
  const path = id === null ? "/agents" : `/agents/${id}`;
  try {
    const upstream = await sendToRegistry(config, path, method, body);
    if (upstream.status === 403) return json({ detail: "Agent 仓库连接认证失败" }, 502);
    return json(upstream.data, upstream.status);
  } catch (error) {
    if (error instanceof Error && ["TimeoutError", "AbortError"].includes(error.name)) {
      return json({ detail: method === "GET" ? "读取仓库超时，请重试" : "保存响应超时，请先重新读取确认是否已保存" }, 504);
    }
    return json({ detail: "暂时无法连接 Agent 仓库" }, 502);
  }
}

export const GET = (request: Request) => forward(request, "GET");
export const POST = (request: Request) => forward(request, "POST");
export const PUT = (request: Request) => forward(request, "PUT");
