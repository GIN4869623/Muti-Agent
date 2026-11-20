export type IntentConfig = {
  baseUrl: string;
  token: string;
  timeoutMs: number;
};

export function loadIntentConfig(): IntentConfig | null {
  const baseUrl = process.env.INTENT_API_URL?.trim().replace(/\/+$/, "");
  const token = process.env.INTENT_API_TOKEN?.trim() || process.env.ORCHESTRATOR_API_TOKEN?.trim();
  if (!baseUrl || !token) return null;
  try {
    const url = new URL(baseUrl);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash || url.pathname !== "/") return null;
  } catch {
    return null;
  }
  const value = Number(process.env.INTENT_API_TIMEOUT_MS ?? 10_000);
  const timeoutMs = Number.isInteger(value) && value >= 1_000 && value <= 30_000 ? value : 10_000;
  return { baseUrl, token, timeoutMs };
}
