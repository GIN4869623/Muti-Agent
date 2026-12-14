"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { GripHorizontal, LoaderCircle, MessageSquareText, PanelRightClose, PanelRightOpen, X } from "lucide-react";
import { useDraggablePanel } from "@/hooks/useDraggablePanel";
import { ModelSelector } from "@/components/model-selector";
import { WorkflowResult, WorkflowReply } from "@/components/workflow-result";
import { orchestratorStatusNames } from "@/lib/integrations/orchestrator";
import { readWithRetry } from "@/lib/integrations/read-with-retry";
import type { ForwardedRun } from "@/lib/integrations/intent";
import type { OrchestratorHealth, OrchestratorResult } from "@/lib/integrations/orchestrator";
import styles from "./orchestrator-panel.module.css";
import layout from "@/app/command-center/command-center.module.css";
import flow from "@/app/command-center/collaboration.module.css";

export function OrchestratorPanel({ forwardedRun, onRunningChange, onHealthChange, onSnapshot, fallbackResult, clearedReplyId }: {
  forwardedRun: ForwardedRun | null;
  onRunningChange: (request: string | null) => void;
  onHealthChange: (health: OrchestratorHealth | null) => void;
  onSnapshot: (snapshot: OrchestratorResult) => void;
  fallbackResult: OrchestratorResult | null;
  clearedReplyId: string | null;
}) {
  const [health, setHealth] = useState<OrchestratorHealth | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<OrchestratorResult | null>(null);
  const [error, setError] = useState("");
  const [open, setOpen] = useState(false);
  const panelRef = useRef<HTMLElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const drag = useDraggablePanel(panelRef, open, "command-center.orchestrator-panel-position.v1", triggerRef);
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
    let disposed = false;
    let controller: AbortController | null = null;
    const refresh = async () => {
      if (controller) return;
      controller = new AbortController();
      try {
        const response = await readWithRetry("/api/integrations/orchestrator", controller.signal);
        const data = await response.json();
        if (!response.ok || data.status !== "ok") throw new Error(data.detail || "编排服务暂不可用");
        if (!disposed) { setHealth(data); onHealthChange(data); }
      } catch {
        if (!disposed) {
          setHealth(null);
          onHealthChange(null);
        }
      } finally {
        controller = null;
      }
    };
    void refresh();
    const timer = window.setInterval(() => { void refresh(); }, 10_000);
    return () => { disposed = true; window.clearInterval(timer); controller?.abort(); };
  }, [onHealthChange]);

  useEffect(() => {
    if (!forwardedRun) return;
    const controller = new AbortController();
    let disposed = false;
    const track = async () => {
      setBusy(true); setResult(null); setError("");
      onRunningChange(forwardedRun.request);
      const deadline = Date.now() + 15 * 60_000;
      try {
        while (!disposed) {
          const response = await fetch(`/api/integrations/orchestrator?request_id=${encodeURIComponent(forwardedRun.request_id)}`, {
            cache: "no-store", signal: controller.signal,
          });
          const data = await response.json();
          if (!response.ok) throw new Error(data.detail || "无法查询编排执行状态");
          if (data.request_id !== forwardedRun.request_id || typeof data.status !== "string") throw new Error("编排服务返回的请求编号或状态无效");
          const hasPlanState = typeof data.final_answer === "string" && Array.isArray(data.plan_history)
            && data.task_statuses && data.results;
          if (data.status !== "running" && !hasPlanState) throw new Error("编排服务返回的结果不完整");
          if (!disposed && hasPlanState) {
            onSnapshot(data);
            if (data.status !== "running") setResult(data);
          }
          if (data.status !== "running") break;
          if (Date.now() > deadline) throw new Error("等待编排结果超时，请先检查后端执行状态");
          await new Promise<void>(resolve => window.setTimeout(resolve, 1500));
        }
      } catch (cause) {
        if (!disposed) setError(cause instanceof Error ? cause.message : "编排跟踪失败");
      } finally {
        if (!disposed) { setBusy(false); onRunningChange(null); }
      }
    };
    void track();
    return () => { disposed = true; controller.abort(); };
  }, [forwardedRun, onRunningChange, onSnapshot]);

  const latestResult = forwardedRun && result?.request_id === forwardedRun.request_id ? result : fallbackResult;
  const cleared = (forwardedRun?.request_id ?? latestResult?.request_id) === clearedReplyId;
  const visibleRun = cleared ? null : forwardedRun;
  const visibleResult = cleared ? null : latestResult;
  const visibleError = visibleRun && !visibleResult ? error : "";
  return <section className={flow.panel} data-active={!!forwardedRun && busy} aria-label="编排执行跟踪" data-testid="orchestrator-panel">
    <div className={flow.panelHeading}>
      <MessageSquareText aria-hidden="true" />
      <h3>编排跟踪</h3>
      <button ref={triggerRef} type="button" className={flow.panelAction}
        aria-haspopup="dialog" aria-expanded={open} aria-controls="orchestrator-task-panel"
        onClick={() => { if (open) close(); else setOpen(true); }}>
        {busy ? <LoaderCircle className={styles.spin} aria-hidden="true" /> : open ? <PanelRightClose aria-hidden="true" /> : <PanelRightOpen aria-hidden="true" />}
        查看详情
      </button>
    </div>
    <p className={flow.panelStatus} role="status">{visibleResult
      ? orchestratorStatusNames[visibleResult.status] ?? visibleResult.status
      : busy ? "正在规划、调度与复盘" : health ? "等待动态编排任务" : "编排服务未连接"}</p>
    {visibleError ? <p className={styles.error} role="alert">{visibleError}</p> : null}
    {visibleResult ? <WorkflowReply result={visibleResult} /> : null}
    {open ? <aside ref={panelRef} id="orchestrator-task-panel" className={layout.ragPanel}
      role="dialog" aria-modal="false" aria-labelledby="orchestrator-task-panel-title" tabIndex={-1}>
      <div className={layout.ragPanelHeader}>
        <button type="button" className={layout.ragPanelDragHandle} aria-label="移动编排跟踪面板" {...drag}>
          <span className={layout.ragPanelHeaderIcon}><MessageSquareText aria-hidden="true" /></span>
          <span id="orchestrator-task-panel-title" className={layout.ragPanelTitle}>编排执行跟踪</span>
          <GripHorizontal className={layout.ragPanelGrip} aria-hidden="true" />
        </button>
        <button type="button" className={layout.ragPanelClose} aria-label="关闭编排跟踪面板" onClick={close}><X aria-hidden="true" /></button>
      </div>
      <div className={layout.ragPanelBody}>
        <p className={styles.hint}>接收意图服务转交的复杂任务，不重复识别意图。</p>
        {!health ? <p className={styles.error} role="status">编排服务尚未连接。</p> : null}
        <ModelSelector service="orchestrator" busy={busy || !!health?.busy} />
        {visibleRun ? <>
          <p className={styles.answer}>已接收请求：{visibleRun.request}</p>
          <p className={styles.hint}>请求 {visibleRun.request_id}</p>
        </> : <p className={styles.hint}>请从意图识别智能体的“提交请求”入口发起任务。只有动态编排请求会自动转交到这里。</p>}
        {busy ? <p className={styles.hint} role="status">正在规划、调度与复盘…</p> : null}
        {visibleError ? <p className={styles.error} role="alert">{visibleError}</p> : null}
        {visibleResult ? <WorkflowResult result={visibleResult} /> : null}
      </div>
    </aside> : null}
  </section>;
}
