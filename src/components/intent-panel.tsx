"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { BrainCircuit, GripHorizontal, LoaderCircle, PanelRightClose, PanelRightOpen, ScanSearch, X } from "lucide-react";
import { useDraggablePanel } from "@/hooks/useDraggablePanel";
import { isIntentHealth, isIntentRun, isIntentSubmission, intentPhaseNames, type ForwardedRun, type IntentHealth, type IntentRun } from "@/lib/integrations/intent";
import { orchestratorAgentNames } from "@/lib/integrations/orchestrator";
import { ModelSelector } from "@/components/model-selector";
import { readWithRetry } from "@/lib/integrations/read-with-retry";
import { WorkflowResult, WorkflowReply } from "@/components/workflow-result";
import { IntentSummary } from "@/components/intent-summary";
import styles from "./orchestrator-panel.module.css";
import layout from "@/app/command-center/command-center.module.css";
import flow from "@/app/command-center/collaboration.module.css";

const intentStatusPollDelayMs = 500;

export function IntentPanel({ onRunningChange, onOrchestrationRun, onRunChange, onConnectionChange, clearedReplyId }: {
  onRunningChange: (request: string | null) => void;
  onOrchestrationRun: (run: ForwardedRun) => void;
  onRunChange: (run: IntentRun | null) => void;
  onConnectionChange: (connected: boolean) => void;
  clearedReplyId: string | null;
}) {
  const [health, setHealth] = useState<IntentHealth | null>(null);
  const [connection, setConnection] = useState("正在连接意图识别服务…");
  const [message, setMessage] = useState("");
  const [lastRun, setRun] = useState<IntentRun | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [open, setOpen] = useState(false);
  const panelRef = useRef<HTMLElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const pending = useRef<AbortController | null>(null);
  const mounted = useRef(true);
  const drag = useDraggablePanel(panelRef, open, "command-center.intent-panel-position.v1", triggerRef);
  const close = useCallback(() => {
    setOpen(false);
    triggerRef.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    if (!open) return;
    panelRef.current?.focus({ preventScroll: true });
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.preventDefault(); close(); }
    };
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, [open, close]);

  useEffect(() => {
    mounted.current = true;
    let disposed = false;
    let controller: AbortController | null = null;
    const refresh = async () => {
      if (controller) return;
      controller = new AbortController();
      try {
        const response = await readWithRetry("/api/integrations/intent", controller.signal);
        const data = await response.json();
        if (!response.ok || !isIntentHealth(data)) throw new Error(data.detail || "意图识别服务返回的状态无效");
        if (!disposed) { setHealth(data); setConnection("意图识别服务已连接"); onConnectionChange(true); }
      } catch (cause) {
        if (!disposed) {
          setHealth(null);
          onConnectionChange(false);
          setConnection(cause instanceof Error ? cause.message : "意图识别服务暂不可用");
        }
      } finally {
        controller = null;
      }
    };
    void refresh();
    const timer = window.setInterval(() => { void refresh(); }, 10_000);
    return () => {
      disposed = true;
      mounted.current = false;
      window.clearInterval(timer);
      controller?.abort();
      pending.current?.abort();
    };
  }, [onConnectionChange]);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const request = message.trim();
    if (!request || pending.current || !health || health.busy) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setError("");
    setRun(null);
    onRunningChange(request);
    let requestId = "";
    try {
      const response = await fetch("/api/integrations/intent", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ request }), signal: controller.signal,
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail || "请求提交失败");
      if (!isIntentSubmission(data)) throw new Error("意图服务未返回有效的请求编号");
      requestId = data.request_id;
      let forwarded = false;
      const deadline = Date.now() + 15 * 60_000;
      while (true) {
        const poll = await fetch(`/api/integrations/intent?request_id=${encodeURIComponent(requestId)}`, {
          cache: "no-store", signal: controller.signal,
        });
        const state = await poll.json();
        if (!poll.ok) throw new Error(state.detail || "无法查询请求状态，请先检查后端执行情况");
        if (!isIntentRun(state) || state.request_id !== requestId) throw new Error("意图服务返回的执行状态无效");
        if (mounted.current) {
          setRun(state);
          onRunChange(state);
          if (state.orchestration_request_id && !forwarded) {
            forwarded = true;
            onOrchestrationRun({ request_id: state.orchestration_request_id, request });
          }
        }
        if (state.status !== "running") break;
        if (Date.now() > deadline) throw new Error("等待请求结束超时，请先检查后端执行状态，勿重复提交");
        await new Promise<void>(resolve => window.setTimeout(resolve, intentStatusPollDelayMs));
        if (controller.signal.aborted) throw new DOMException("已离开页面", "AbortError");
      }
    } catch (cause) {
      if (mounted.current) setError(`${cause instanceof Error ? cause.message : "请求处理失败"}${requestId ? `（请求 ${requestId}）` : ""}`);
    } finally {
      pending.current = null;
      if (mounted.current) { setBusy(false); onRunningChange(null); }
    }
  };

  const cleared = lastRun?.request_id === clearedReplyId;
  const run = cleared ? null : lastRun;
  const visibleError = cleared ? "" : error;
  const forwarded = !!run?.orchestration_request_id;
  const tracking = busy && (!run || run.status === "running");
  const routingDetails = run && (run.intent || run.execution_targets.length > 0) ? <>
    {run.intent ? <IntentSummary intent={run.intent} handlingMode={run.handling_mode ?? undefined} /> : null}
    {run.execution_targets.length ? <p className={styles.routeBadge}>分流目标：{run.execution_targets.map(target => target === "orchestrator" ? "编排智能体" : orchestratorAgentNames[target] ?? target).join(" → ")}</p> : null}
  </> : null;
  return (
    <section className={flow.panel} data-active={tracking && !forwarded} aria-labelledby="intent-service-heading" data-testid="intent-service-card">
      <div className={flow.panelHeading}>
        <BrainCircuit aria-hidden="true" />
        <h3 id="intent-service-heading">意图识别</h3>
        <button ref={triggerRef} type="button" className={flow.panelAction}
          aria-haspopup="dialog" aria-expanded={open} aria-controls="intent-analysis-panel"
          onClick={() => { if (open) close(); else setOpen(true); }}>
          {busy ? <LoaderCircle className={styles.spin} aria-hidden="true" /> : open ? <PanelRightClose aria-hidden="true" /> : <PanelRightOpen aria-hidden="true" />}
          提交请求
        </button>
      </div>
      <p className={flow.panelStatus} role="status">{tracking
        ? forwarded ? "已转交编排智能体" : run ? intentPhaseNames[run.phase] : "正在识别意图"
        : !run && health?.busy ? "服务正在处理请求" : connection}</p>
      {visibleError ? <p className={styles.error} role="alert">{visibleError}</p> : null}
      {run && !forwarded && run.status !== "running" ? <WorkflowReply result={run} /> : null}
      {open ? (
        <aside ref={panelRef} id="intent-analysis-panel" className={layout.ragPanel} role="dialog"
          aria-modal="false" aria-labelledby="intent-analysis-panel-title" tabIndex={-1}>
          <div className={layout.ragPanelHeader}>
            <button type="button" className={layout.ragPanelDragHandle} aria-label="移动意图分析面板" {...drag}>
              <span className={layout.ragPanelHeaderIcon}><BrainCircuit aria-hidden="true" /></span>
              <span id="intent-analysis-panel-title" className={layout.ragPanelTitle}>请求识别与分流</span>
              <GripHorizontal className={layout.ragPanelGrip} aria-hidden="true" />
            </button>
            <button type="button" className={layout.ragPanelClose} aria-label="关闭意图分析面板" onClick={close}><X aria-hidden="true" /></button>
          </div>
          <div className={layout.ragPanelBody}>
            <p className={styles.hint}>识别后自动分流并执行；必要参数不全时先请求补充信息。</p>
            {!health ? <p className={styles.error} role="status">{connection}</p> : null}
            <ModelSelector service="intent" busy={busy || !!health?.busy} />
            <form className={styles.form} onSubmit={submit}>
              <label htmlFor="intent-request">想让智能体做什么？</label>
              <textarea id="intent-request" value={message} onChange={event => setMessage(event.target.value)}
                onKeyDown={event => {
                  if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
                  event.preventDefault();
                  if (!event.repeat) event.currentTarget.form?.requestSubmit();
                }}
                rows={3} maxLength={2000} placeholder="例如：查询有哪些可用设备" disabled={busy} />
              <div className={styles.actions}>
                <span>{busy ? run ? intentPhaseNames[run.phase] : "正在识别意图…" : health?.busy ? "服务正在处理其他请求" : "Enter 发送 · Shift+Enter 换行"}</span>
                <button type="submit" disabled={!message.trim() || busy || !health || health.busy}>
                  {busy ? <LoaderCircle className={styles.spin} aria-hidden="true" /> : <ScanSearch aria-hidden="true" />}
                  {busy ? "正在处理" : "识别并执行"}
                </button>
              </div>
            </form>
            {visibleError ? <p className={styles.error} role="alert">{visibleError}</p> : null}
            {run ? <div className={styles.result} aria-live="polite" data-testid="intent-result">
              <div className={styles.resultHeading}>
                <strong>{intentPhaseNames[run.phase]}</strong>
                <small>请求 {run.request_id}</small>
              </div>
              <p className={styles.answer}>{run.user_request}</p>
              {routingDetails ? tracking ? routingDetails : (
                <details key={run.request_id} className={styles.intentDetails}>
                  <summary>上次识别详情</summary>
                  {routingDetails}
                </details>
              ) : null}
              {run.orchestration_request_id ? <p className={styles.hint}>已转交编排服务，可在“编排跟踪”查看执行进度。</p> : null}
              {run.status !== "running" && !run.orchestration_request_id
                ? <WorkflowResult result={run} showIntent={false} /> : null}
            </div> : null}
          </div>
        </aside>
      ) : null}
    </section>
  );
}
