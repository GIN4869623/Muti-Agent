export type ModelProvider = "ollama" | "deepseek";
export type ModelSettings = {
  provider: ModelProvider;
  model: string;
  providers: Array<{ id: ModelProvider; label: string; model: string; configured: boolean; detail: string | null }>;
};
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
export function isModelSettings(value: unknown): value is ModelSettings {
  return object(value) && ["ollama", "deepseek"].includes(String(value.provider)) && typeof value.model === "string"
    && Array.isArray(value.providers) && value.providers.length === 2
    && new Set(value.providers.map(p => object(p) ? p.id : null)).size === 2
    && value.providers.every(p => object(p) && ["ollama", "deepseek"].includes(String(p.id))
      && typeof p.label === "string" && typeof p.model === "string" && typeof p.configured === "boolean"
      && (p.detail === null || typeof p.detail === "string"));
}
