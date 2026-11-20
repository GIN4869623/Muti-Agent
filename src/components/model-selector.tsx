"use client";
import { useEffect, useState } from "react";
import { isModelSettings, type ModelSettings, type ModelProvider } from "@/lib/integrations/model-settings";
import styles from "./orchestrator-panel.module.css";
export function ModelSelector({ service, busy }: { service: "intent" | "orchestrator"; busy: boolean }) {
  const [settings, setSettings] = useState<ModelSettings | null>(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    void fetch(`/api/integrations/models?service=${service}`, { cache: "no-store", signal: controller.signal })
      .then(async response => {
        const data: unknown = await response.json();
        if (!response.ok || !isModelSettings(data)) throw new Error("暂时无法读取模型路径");
        setSettings(data);
      }).catch(cause => { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "读取模型路径失败"); });
    return () => controller.abort();
  }, [service]);
  const select = async (provider: ModelProvider) => {
    if (!settings || saving || busy || provider === settings.provider) return;
    setSaving(true); setError("");
    try {
      const response = await fetch(`/api/integrations/models?service=${service}`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ provider }),
      });
      const data = await response.json();
      if (!response.ok || !isModelSettings(data)) throw new Error(data.detail || "模型切换失败");
      setSettings(data);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "模型切换失败"); }
    finally { setSaving(false); }
  };
  return <div className={styles.modelSelector}>
    <label htmlFor={`${service}-model-provider`}>调用模型</label>
    <select id={`${service}-model-provider`} value={settings?.provider ?? ""} disabled={!settings || busy || saving}
      onChange={event => { void select(event.target.value as ModelProvider); }}>
      {!settings ? <option value="">正在读取模型路径…</option> : settings.providers.map(provider =>
        <option key={provider.id} value={provider.id} disabled={!provider.configured}>
          {provider.label} · {provider.model || "未配置"}{provider.configured ? "" : "（未配置）"}
        </option>)}
    </select>
    {settings ? <p className={styles.hint} role="status">{saving ? "正在切换模型…" : `当前：${settings.provider === "deepseek" ? "云端 DeepSeek" : "本地 Ollama"} · ${settings.model}`}</p> : null}
    {error ? <p className={styles.error} role="alert">{error}</p> : null}
  </div>;
}
