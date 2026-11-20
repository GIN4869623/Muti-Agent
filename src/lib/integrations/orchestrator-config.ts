export type OrchestratorConfig = {
  baseUrl: string;
  token: string;
  timeoutMs: number;
};

export function loadOrchestratorConfig(): OrchestratorConfig | null {
  const baseUrl = process.env.ORCHESTRATOR_API_URL?.trim().replace(/\/+$/, "");
  const token = process.env.ORCHESTRATOR_API_TOKEN?.trim();
  if (!baseUrl || !token) return null;
  try {
    const url = new URL(baseUrl);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash || url.pathname !== "/") return null;
  } catch {
    return null;
  }
  const configuredTimeout = Number(process.env.ORCHESTRATOR_API_TIMEOUT_MS ?? 600_000);
  const timeoutMs = Number.isInteger(configuredTimeout) && configuredTimeout >= 1_000 && configuredTimeout <= 900_000
    ? configuredTimeout : 600_000;
  return { baseUrl, token, timeoutMs };
}
