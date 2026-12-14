"use client";

import { type CSSProperties, useEffect, useRef, useState } from "react";
import { ArrowLeft, ChevronRight, ListTree, X } from "lucide-react";

import { handlingModeNames, intentTypeNames } from "@/lib/integrations/intent";
import { buildTraceRows, traceOutcomeLabels, type TraceDetail, type TraceHistory, type TraceOutcome, type TraceSpan, type TraceSummary } from "@/lib/integrations/trace-history";

import styles from "./trace-history-panel.module.css";

const spanNames: Record<string, string> = {
  "console.request": "控制台请求",
  "intent.analyze": "意图识别",
  "llm.intent": "意图模型用量",
  "workflow.dispatch": "任务分流",
  "orchestration.run": "编排执行",
  "orchestration.plan": "生成任务计划",
  "agent.activate": "激活 Agent",
  "agent.invoke": "调用 Agent",
  "intent.receive_result": "意图服务接收执行结果",
};
const agentNames: Record<string, string> = {
  knowledge: "知识 Agent",
  device_manager: "网络监管 Agent",
  ris: "RIS Agent",
  usrp: "USRP Agent",
};
const dateTime = new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium", timeStyle: "medium" });

function duration(ms: number | null) {
  if (ms === null) return "—";
  return ms >= 1000 ? `${(ms / 1000).toFixed(2)} 秒` : `${ms} 毫秒`;
}

function labelFor(names: Record<string, string>, value: string) {
  return Object.hasOwn(names, value) ? names[value] : value;
}

function spanLabel(span: TraceSpan) {
  if (span.name === "agent.activate" && span.agent) {
    return `激活 ${labelFor(agentNames, span.agent)}`;
  }
  return span.name === "agent.invoke" && span.agent
    ? `调用${labelFor(agentNames, span.agent)}` : labelFor(spanNames, span.name);
}

function Outcome({ value }: { value: TraceOutcome | null }) {
  return value ? <span className={styles.outcome} data-outcome={value}>{traceOutcomeLabels[value]}</span> : null;
}

export function TraceHistoryPanel({ buttonClassName, currentTraceId }: {
  buttonClassName: string;
  currentTraceId?: string | null;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const launcher = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const pending = useRef<AbortController | null>(null);
  const [history, setHistory] = useState<TraceHistory | null>(null);
  const [entry, setEntry] = useState<TraceSummary | null>(null);
  const [detail, setDetail] = useState<TraceDetail | null>(null);
  const [selectedSpan, setSelectedSpan] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => () => pending.current?.abort(), []);

  async function load<T>(params: URLSearchParams, receive: (value: T) => void) {
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    setLoading(true);
    setError(null);
    try {
      const response = await fetch(`/api/integrations/trace-history?${params}`, { signal: controller.signal });
      const body = await response.json();
      if (!response.ok) throw new Error(typeof body?.detail === "string" ? body.detail : "暂时无法读取执行轨迹。");
      if (!controller.signal.aborted) receive(body as T);
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "暂时无法读取执行轨迹。");
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        setLoading(false);
      }
    }
  }

  function loadHistory() {
    void load<TraceHistory>(new URLSearchParams(), setHistory);
  }

  function openEntry(trace: TraceSummary) {
    setEntry(trace);
    setDetail(null);
    setSelectedSpan(null);
    heading.current?.focus();
    void load<TraceDetail>(new URLSearchParams({ trace_id: trace.traceId }), setDetail);
  }

  function cancelRequest() {
    pending.current?.abort();
    pending.current = null;
    setLoading(false);
    setError(null);
  }

  function openHistory() {
    setEntry(null);
    setDetail(null);
    setHistory(null);
    dialog.current?.showModal();
    loadHistory();
  }

  const rows = detail ? buildTraceRows(detail.spans) : [];
  const activeSpan = detail?.spans.find(span => span.spanId === selectedSpan) ?? rows[0]?.span;

  return <>
    <button ref={launcher} className={buttonClassName} type="button" aria-haspopup="dialog"
      aria-controls="trace-history-panel" onClick={openHistory}>
      <ListTree aria-hidden="true" />查看执行轨迹
    </button>
    <dialog ref={dialog} id="trace-history-panel" aria-labelledby="trace-history-title"
      className={styles.dialog} data-view={entry ? "tree" : "history"}
      onClose={() => { cancelRequest(); launcher.current?.focus({ preventScroll: true }); }}>
      <header className={styles.header}>
        <h2 ref={heading} id="trace-history-title" tabIndex={-1}>
          <ListTree aria-hidden="true" />{entry ? "执行树" : "执行轨迹历史"}
        </h2>
        <button className={styles.closeButton} type="button" aria-label="关闭执行轨迹" onClick={() => dialog.current?.close()}>
          <X aria-hidden="true" />
        </button>
      </header>
      <div className={styles.content}>
        {entry && <div className={styles.toolbar}>
          <button className={styles.textButton} type="button" onClick={() => {
            cancelRequest(); setEntry(null); setDetail(null); heading.current?.focus();
          }}><ArrowLeft aria-hidden="true" />返回历史记录</button>
          <span><time dateTime={entry.startedAt}>{dateTime.format(new Date(entry.startedAt))}</time> · {duration(entry.durationMs)}</span>
        </div>}
        {loading && <p className={styles.hint} role="status">{entry ? "正在读取执行树…" : "正在读取历史记录…"}</p>}
        {error && <div className={styles.error} role="alert">
          <span>{error}</span>
          <button className={styles.textButton} type="button"
            onClick={() => entry ? openEntry(entry) : loadHistory()}>重试</button>
        </div>}
        {entry === null && history && <>
          {history.traces.length === 0 && !loading && !error && <p className={styles.hint}>暂无执行记录。</p>}
          <ul className={styles.history} aria-label="历史记录">
            {history.traces.map(trace => <li key={trace.traceId}>
              <button type="button" className={styles.historyItem} onClick={() => openEntry(trace)}>
                <span className={styles.historyLabel}>
                  <strong><time dateTime={trace.startedAt}>{dateTime.format(new Date(trace.startedAt))}</time>
                    {trace.traceId === currentTraceId && <span className={styles.current}>本次</span>}
                  </strong>
                  <code>{trace.requestId ?? trace.traceId}</code>
                </span>
                <span className={styles.metrics}>{duration(trace.durationMs)}<Outcome value={trace.outcome} /><ChevronRight aria-hidden="true" /></span>
              </button>
            </li>)}
          </ul>
        </>}
        {entry && activeSpan && <div className={styles.treeLayout}>
          <ul className={styles.tree} aria-label="执行树">
            {rows.map(({ span, depth }) => <li key={span.spanId} className={styles.treeRow} data-nested={depth > 0}
              style={{ "--trace-indent": `${Math.min(depth, 9) * 12}px` } as CSSProperties}>
              <button type="button" className={styles.node} aria-pressed={activeSpan.spanId === span.spanId}
                onClick={() => setSelectedSpan(span.spanId)}>
                <span>{spanLabel(span)}</span>
                <span className={styles.metrics}>{duration(span.durationMs)}<Outcome value={span.outcome} /></span>
              </button>
            </li>)}
          </ul>
          <section className={styles.details} aria-labelledby="trace-span-details">
            <h3 id="trace-span-details">{spanLabel(activeSpan)}</h3>
            <dl>
              <div><dt>节点名称</dt><dd><code>{activeSpan.name}</code></dd></div>
              <div><dt>耗时</dt><dd>{duration(activeSpan.durationMs)}</dd></div>
              {activeSpan.outcome && <div><dt>状态</dt><dd><Outcome value={activeSpan.outcome} /></dd></div>}
              {activeSpan.intentType && <div><dt>意图</dt><dd>{labelFor(intentTypeNames, activeSpan.intentType)}</dd></div>}
              {activeSpan.intentReason && <div><dt>判断依据</dt><dd>{activeSpan.intentReason}</dd></div>}
              {activeSpan.name === "llm.intent" && <>
                <div><dt>模型</dt><dd>{activeSpan.model ?? "—"}</dd></div>
                <div><dt>输入 token</dt><dd>{activeSpan.promptTokens ?? "—"}</dd></div>
                <div><dt>输出 token</dt><dd>{activeSpan.completionTokens ?? "—"}</dd></div>
                <div><dt>总 token</dt><dd>{activeSpan.totalTokens ?? "—"}</dd></div>
              </>}
              {activeSpan.handlingMode && <div><dt>分流方式</dt><dd>{labelFor(handlingModeNames, activeSpan.handlingMode)}</dd></div>}
              {activeSpan.name === "intent.receive_result" && activeSpan.handlingMode && <div>
                <dt>结果来源</dt><dd>{activeSpan.handlingMode === "orchestrated" ? "编排服务" : "本地执行器"}</dd>
              </div>}
              {activeSpan.resultOutcome && <div><dt>执行结果</dt><dd><Outcome value={activeSpan.resultOutcome} /></dd></div>}
              {activeSpan.agent && <div><dt>Agent</dt><dd>{labelFor(agentNames, activeSpan.agent)}</dd></div>}
              {activeSpan.attempt !== null && <div><dt>尝试次数</dt><dd>{activeSpan.attempt}</dd></div>}
              {activeSpan.errorType && <div><dt>错误类型</dt><dd className={styles.fault}>{activeSpan.errorType}</dd></div>}
              {entry.requestId && <div><dt>请求 ID</dt><dd><code>{entry.requestId}</code></dd></div>}
              <div><dt>Trace ID</dt><dd><code>{entry.traceId}</code></dd></div>
            </dl>
          </section>
        </div>}
      </div>
    </dialog>
  </>;
}
