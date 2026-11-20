"use client";

import { useRef, useState, type FormEvent } from "react";
import { ArrowLeft, Database, Pencil, Plus, X } from "lucide-react";
import styles from "./agent-registry-panel.module.css";

const ENDPOINT = "/api/integrations/agent-registry";
const agentUrl = (id: string) => `${ENDPOINT}?id=${encodeURIComponent(id)}`;

type AgentSummary = { agent_id: string; description: string };
type Capability = { id: string; description: string; required_inputs?: string[]; constraints?: string[] };
type AgentInterface = {
  protocol: "http" | "sse" | "tcp";
  url: string;
  description: string;
  method?: string;
  verification?: "configured" | "verified";
};
type AgentProfile = AgentSummary & { name: string; capabilities: Capability[]; constraints?: string[]; interfaces?: AgentInterface[] };
type AgentRecord = { revision: number; profile: AgentProfile };
type Editor = {
  revision: number | null;
  profile: Omit<AgentProfile, "capabilities"> & { capabilities: (Capability & { key: number })[] };
};

async function request<T>(url: string, options?: RequestInit): Promise<T> {
  const response = await fetch(url, { ...options, cache: "no-store" });
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new Error(data?.detail || "仓库请求失败，请重试");
  return data as T;
}

function ListField({ label, values, onChange, optional = false }: {
  label: string;
  values?: string[];
  onChange: (values: string[] | undefined) => void;
  optional?: boolean;
}) {
  const items = values ?? [];
  return <div className={styles.listField}>
    {optional
      ? <label className={styles.checkbox}><input type="checkbox" checked={values !== undefined}
        onChange={event => onChange(event.target.checked ? [] : undefined)} />{label}</label>
      : <span>{label}</span>}
    {(!optional || values !== undefined) && <>
      {items.map((value, index) => <div className={styles.listRow} key={index}>
        <textarea rows={1} value={value} required aria-label={`${label} ${index + 1}`}
          onChange={event => onChange(items.map((item, position) => position === index ? event.target.value : item))} />
        <button type="button" className={styles.iconButton} aria-label={`移除${label} ${index + 1}`}
          onClick={() => onChange(items.filter((_, position) => position !== index))}><X aria-hidden="true" /></button>
      </div>)}
      <button type="button" className={styles.textButton} onClick={() => onChange([...items, ""])}>
        <Plus aria-hidden="true" />添加{optional ? "输入" : label}
      </button>
    </>}
  </div>;
}

function InterfaceFields({ interfaces, onChange }: { interfaces: AgentInterface[]; onChange: (values: AgentInterface[]) => void }) {
  function update(index: number, item: AgentInterface) {
    onChange(interfaces.map((value, position) => position === index ? item : value));
  }

  return <section className={styles.interfaceFields} aria-labelledby="agent-interface-heading">
    <div className={styles.toolbar}>
      <h4 id="agent-interface-heading">服务位置与接口</h4>
      <button type="button" className={styles.textButton} onClick={() => onChange([...interfaces, {
        protocol: "http", method: "POST", url: "", description: "", verification: "configured",
      }])}><Plus aria-hidden="true" />添加接口</button>
    </div>
    {interfaces.length === 0 && <p className={styles.muted}>尚未登记服务接口。</p>}
    {interfaces.map((item, index) => <fieldset className={styles.capability} key={index}>
      <legend>接口 {index + 1}</legend>
      <div className={styles.interfaceOptions}>
        <label>协议<select value={item.protocol} onChange={event => {
          const protocol = event.target.value as AgentInterface["protocol"];
          update(index, { ...item, protocol, method: protocol === "tcp" ? undefined : item.method ?? "POST" });
        }}>
          <option value="http">HTTP / HTTPS</option><option value="sse">SSE</option><option value="tcp">TCP</option>
        </select></label>
        {item.protocol !== "tcp" && <label>请求方法<select value={item.method ?? "POST"}
          onChange={event => update(index, { ...item, method: event.target.value })}>
          {["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"].map(method => <option key={method}>{method}</option>)}
        </select></label>}
      </div>
      <label>完整接口地址<input type="url" required value={item.url}
        placeholder={item.protocol === "tcp" ? "tcp://主机:端口" : "https://主机:端口/接口路径"}
        onChange={event => update(index, { ...item, url: event.target.value })} /></label>
      <label>接口用途<input required value={item.description}
        onChange={event => update(index, { ...item, description: event.target.value })} /></label>
      <label>核对状态<select value={item.verification ?? ""} onChange={event => update(index, {
        ...item, verification: (event.target.value || undefined) as AgentInterface["verification"],
      })}>
        <option value="">未注明</option><option value="configured">已配置，未验证可用</option><option value="verified">已验证可用</option>
      </select></label>
      <button type="button" className={styles.textButton} onClick={() => onChange(interfaces.filter((_, position) => position !== index))}>
        <X aria-hidden="true" />移除此接口
      </button>
    </fieldset>)}
  </section>;
}

export function AgentRegistryPanel() {
  const dialog = useRef<HTMLDialogElement>(null);
  const launcher = useRef<HTMLButtonElement>(null);
  const nextKey = useRef(0);
  const [summaries, setSummaries] = useState<AgentSummary[]>([]);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [operation, setOperation] = useState<"list" | "details" | "save" | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const busy = operation !== null;

  function showError(caught: unknown) {
    setError(caught instanceof Error ? caught.message : "仓库请求失败，请重试");
  }

  async function loadList() {
    setOperation("list");
    setError("");
    try { setSummaries(await request<AgentSummary[]>(ENDPOINT)); }
    catch (caught) { showError(caught); }
    finally { setOperation(null); }
  }

  async function loadAgent(id: string) {
    setOperation("details");
    setError("");
    setNotice("");
    try {
      const record = await request<AgentRecord>(agentUrl(id));
      nextKey.current = record.profile.capabilities.length;
      setEditor({ revision: record.revision, profile: {
        ...record.profile, capabilities: record.profile.capabilities.map((capability, key) => ({ ...capability, key })),
      } });
    } catch (caught) { showError(caught); }
    finally { setOperation(null); }
  }

  function startNew() {
    nextKey.current = 1;
    setError("");
    setNotice("");
    setEditor({ revision: null, profile: {
      agent_id: "", name: "", description: "", capabilities: [{ key: 0, id: "", description: "" }],
    } });
  }

  function updateProfile(updates: Partial<Editor["profile"]>) {
    setEditor(current => current ? { ...current, profile: { ...current.profile, ...updates } } : current);
  }

  function updateCapability(key: number, updates: Partial<Capability>) {
    setEditor(current => current ? { ...current, profile: { ...current.profile,
      capabilities: current.profile.capabilities.map(item => item.key === key ? { ...item, ...updates } : item),
    } } : current);
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editor || busy) return;
    setOperation("save");
    setError("");
    setNotice("");
    const { revision, profile: draft } = editor;
    const profile: AgentProfile = { ...draft, capabilities: draft.capabilities.map(item => {
      const capability: Capability = { id: item.id, description: item.description };
      if (item.required_inputs !== undefined) capability.required_inputs = item.required_inputs;
      if (item.constraints !== undefined) capability.constraints = item.constraints;
      return capability;
    }) };
    try {
      const saved = await request<{ agent_id: string; revision: number }>(revision === null ? ENDPOINT : agentUrl(profile.agent_id), {
        method: revision === null ? "POST" : "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(revision === null ? { profile } : { profile, expected_revision: revision }),
      });
      setEditor({ ...editor, revision: saved.revision });
      setSummaries(current => [...current.filter(item => item.agent_id !== saved.agent_id),
        { agent_id: saved.agent_id, description: profile.description },
      ].sort((left, right) => left.agent_id.localeCompare(right.agent_id)));
      setNotice(revision === null ? "Agent 已新增" : "Agent 已更新");
    } catch (caught) { showError(caught); }
    finally { setOperation(null); }
  }

  return <div className={styles.entry}>
    <button ref={launcher} className={styles.launcher} type="button" aria-haspopup="dialog" aria-controls="agent-registry-panel"
      aria-label="Agent 仓库" title="Agent 仓库"
      onClick={() => { dialog.current?.showModal(); if (!editor && !busy) void loadList(); }}>
      <Database aria-hidden="true" /><span>Agent 仓库</span>
    </button>
    <dialog ref={dialog} id="agent-registry-panel" aria-labelledby="agent-registry-title" className={styles.dialog}
      onClose={() => launcher.current?.focus({ preventScroll: true })}>
      <header className={styles.header}>
        <h2 id="agent-registry-title"><Database aria-hidden="true" />Agent 仓库</h2>
        <button type="button" className={styles.iconButton} aria-label="关闭 Agent 仓库"
          onClick={() => dialog.current?.close()}><X aria-hidden="true" /></button>
      </header>
      <div className={styles.content}>
        {editor ? <>
          <div className={styles.toolbar}>
            <button className={styles.textButton} type="button" disabled={busy} onClick={() => {
              setEditor(null); setNotice(""); void loadList();
            }}><ArrowLeft aria-hidden="true" />返回列表</button>
            {editor.revision !== null && <button className={styles.textButton} type="button" disabled={busy}
              onClick={() => void loadAgent(editor.profile.agent_id)}>重新读取</button>}
          </div>
          <h3>{editor.revision === null ? "新增 Agent" : "更新 Agent"}</h3>
          {editor.revision !== null && <p className={styles.muted}>当前编辑第 {editor.revision} 版</p>}
        </> : <div className={styles.toolbar}>
          <h3>仓库记录</h3>
          <button className={styles.primary} type="button" disabled={busy} onClick={startNew}>
            <Plus aria-hidden="true" />新增 Agent
          </button>
        </div>}
        {error && <p className={styles.error} role="alert">{error} {!editor && <button type="button" className={styles.textButton}
          disabled={busy} onClick={() => void loadList()}>重试</button>}</p>}
        {notice && <p className={styles.notice} role="status">{notice}</p>}
        {(operation === "list" || operation === "details") && <p className={styles.muted} role="status">正在读取仓库…</p>}
        {editor ? <form className={styles.form} onSubmit={save}>
          <fieldset disabled={busy} className={styles.fields}>
            <label>Agent ID<input required pattern="[a-z][a-z0-9_]*" title="以小写字母开头，可包含数字和下划线"
              readOnly={editor.revision !== null} value={editor.profile.agent_id}
              onChange={event => updateProfile({ agent_id: event.target.value })} /></label>
            <label>名称<input required value={editor.profile.name}
              onChange={event => updateProfile({ name: event.target.value })} /></label>
            <label>Agent 简述<textarea required rows={2} value={editor.profile.description}
              onChange={event => updateProfile({ description: event.target.value })} /></label>
            <InterfaceFields interfaces={editor.profile.interfaces ?? []} onChange={interfaces => updateProfile({ interfaces })} />
            <ListField label="Agent 约束" values={editor.profile.constraints} onChange={constraints => updateProfile({ constraints })} />

            <div className={styles.toolbar}>
              <h4>能力</h4>
              <button type="button" className={styles.textButton} onClick={() => updateProfile({ capabilities: [
                ...editor.profile.capabilities, { key: nextKey.current++, id: "", description: "" },
              ] })}><Plus aria-hidden="true" />添加能力</button>
            </div>
            {editor.profile.capabilities.map((capability, index) => <fieldset className={styles.capability} key={capability.key}>
              <legend>能力 {index + 1}</legend>
              <label>能力 ID<input required pattern="[a-z][a-z0-9_.]*" value={capability.id}
                onChange={event => updateCapability(capability.key, { id: event.target.value })} /></label>
              <label>能力描述<textarea required rows={2} value={capability.description}
                onChange={event => updateCapability(capability.key, { description: event.target.value })} /></label>
              <ListField label="声明必填输入" optional values={capability.required_inputs}
                onChange={required_inputs => updateCapability(capability.key, { required_inputs })} />
              <ListField label="能力约束" values={capability.constraints}
                onChange={constraints => updateCapability(capability.key, { constraints })} />
              {editor.profile.capabilities.length > 1 && <button type="button" className={styles.textButton}
                onClick={() => updateProfile({ capabilities: editor.profile.capabilities.filter(item => item.key !== capability.key) })}>
                <X aria-hidden="true" />移除此能力
              </button>}
            </fieldset>)}
          </fieldset>
          <button type="submit" className={styles.primary} disabled={busy}>
            {operation === "save" ? "正在保存…" : editor.revision === null ? "保存新 Agent" : "保存更新"}
          </button>
        </form> : <ul className={styles.agents}>
          {summaries.map(agent => <li key={agent.agent_id}>
            <div><strong>{agent.agent_id}</strong><p>{agent.description}</p></div>
            <button type="button" className={styles.textButton} aria-label={`更新 ${agent.agent_id}`} disabled={busy}
              onClick={() => void loadAgent(agent.agent_id)}><Pencil aria-hidden="true" />更新</button>
          </li>)}
          {!busy && !error && summaries.length === 0 && <li className={styles.muted}>仓库中还没有 Agent。</li>}
        </ul>}
      </div>
    </dialog>
  </div>;
}
