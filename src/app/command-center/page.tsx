"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Bell, BookOpenCheck, Bot, BrainCircuit, CheckCircle2, Clock3, Eraser,
  GripHorizontal, ListTree, Network, PanelRightClose,
  PanelRightOpen, X,
} from "lucide-react";

import { ThemeToggle } from "@/components/theme-toggle";
import { AgentRegistryPanel } from "@/components/agent-registry-panel";
import { useAgentSdrLive } from "@/hooks/useAgentSdrLive";
import { useKnowledgeLive } from "@/hooks/useKnowledgeLive";
import { useDraggablePanel } from "@/hooks/useDraggablePanel";
import type { KnowledgeModelProfile } from "@/lib/integrations/knowledge-answer";
import { useKnowledgeAnswer } from "@/hooks/useKnowledgeAnswer";
import { KnowledgeQueryContent } from "@/components/knowledge-query-content";
import { BusinessTopology } from "@/components/business-topology";
import { CollaborationConnections } from "@/components/collaboration-connections";
import { getBusinessTasks, getFlowSignals, getOrchestrationSnapshot, isDirectKnowledgeRun } from "@/lib/integrations/collaboration-flow";
import { OrchestratorPanel } from "@/components/orchestrator-panel";
import { IntentPanel } from "@/components/intent-panel";
import { TraceHistoryPanel } from "@/components/trace-history-panel";
import { handlingModeNames, intentPhaseNames, intentTypeNames, type ForwardedRun, type IntentRun } from "@/lib/integrations/intent";
import type { OrchestratorHealth, OrchestratorResult } from "@/lib/integrations/orchestrator";

import styles from "./command-center.module.css";
import flow from "./collaboration.module.css";

function AgentMetrics({ items }: { items: readonly (readonly [label: string, value: string])[] }) {
  return <dl className={flow.metrics}>
    {items.map(([label, value]) => (
      <div key={label}><dt>{label}</dt><dd>{value}</dd></div>
    ))}
  </dl>;
}

export default function CommandCenterPage() {
  const {
    agents: liveAgentSdrAgents,
    events: liveActivityEvents,
    eventStreamConnected,
    eventReceiverConnected,
    risConnected,
  } = useAgentSdrLive();
  const knowledge = useKnowledgeLive(liveActivityEvents);
  const [knowledgeSender, setKnowledgeSender] = useState("编排智能体");
  const [knowledgeModelProfile, setKnowledgeModelProfile] = useState<KnowledgeModelProfile>("local");
  const [chatMessage, setChatMessage] = useState("物联网智能体有哪些能力？");
  const knowledgeAnswer = useKnowledgeAnswer();
  const controlStatus = knowledgeAnswer.status;
  const [knowledgePanelOpen, setKnowledgePanelOpen] = useState(false);
  const [knowledgeTab, setKnowledgeTab] = useState<"chat" | "content">("chat");
  const [orchestratorRequest, setOrchestratorRequest] = useState<string | null>(null);
  const [intentRequest, setIntentRequest] = useState<string | null>(null);
  const [forwardedRun, setForwardedRun] = useState<ForwardedRun | null>(null);
  const [{ run: intentRun, observedKnowledgeRequestId }, setIntentProgress] = useState<{
    run: IntentRun | null;
    observedKnowledgeRequestId: string | null;
  }>({ run: null, observedKnowledgeRequestId: null });
  const [orchestration, setOrchestration] = useState<OrchestratorResult | null>(null);
  const [clearedReplyId, setClearedReplyId] = useState<string | null>(null);
  const [intentConnected, setIntentConnected] = useState(false);
  const [orchestratorHealth, setOrchestratorHealth] = useState<OrchestratorHealth | null>(null);
  const [arrivedBusinessDispatches, setArrivedBusinessDispatches] = useState<ReadonlySet<string>>(() => new Set());
  const diagram = useRef<HTMLDivElement>(null);
  const handleIntentRunning = useCallback((request: string | null) => {
    setIntentRequest(request);
    if (request) {
      setIntentProgress({ run: null, observedKnowledgeRequestId: null });
      setForwardedRun(null);
      setOrchestration(null);
      setOrchestratorRequest(null);
      setClearedReplyId(null);
      setArrivedBusinessDispatches(new Set());
    }
  }, []);
  const handleBusinessDispatchArrival = useCallback((id: string) => {
    setArrivedBusinessDispatches(previous => previous.has(id) ? previous : new Set([...previous, id]));
  }, []);
  const handleIntentRunChange = useCallback((run: IntentRun | null) => {
    setIntentProgress(previous => ({
      run,
      observedKnowledgeRequestId: run?.status === "running" && run.phase === "executing" && isDirectKnowledgeRun(run)
        ? run.request_id
        : previous.observedKnowledgeRequestId,
    }));
  }, []);

  const knowledgePanelRef = useRef<HTMLElement>(null);
  const knowledgePanelToggleRef = useRef<HTMLButtonElement>(null);
  const knowledgePanelDrag = useDraggablePanel(
    knowledgePanelRef, knowledgePanelOpen, "command-center.knowledge-panel-position.v1",
  );
  const closeKnowledgePanel = useCallback(() => {
    setKnowledgePanelOpen(false);
    knowledgePanelToggleRef.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    if (knowledgePanelOpen) knowledgePanelRef.current?.focus({ preventScroll: true });
  }, [knowledgePanelOpen]);

  useEffect(() => {
    if (!knowledgePanelOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        closeKnowledgePanel();
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [knowledgePanelOpen, closeKnowledgePanel]);

  const hasStatusConnection = liveAgentSdrAgents?.usrp?.connected === true;
  const usrpLocation = hasStatusConnection
    ? liveAgentSdrAgents?.usrp?.location.match(/^USRP · ([0-9.]+)$/)?.[1] : undefined;
  const signals = useMemo(
    () => getFlowSignals(intentRun, orchestration, liveActivityEvents, Boolean(intentRequest), observedKnowledgeRequestId),
    [intentRun, orchestration, liveActivityEvents, intentRequest, observedKnowledgeRequestId],
  );
  const businessTasks = useMemo(
    () => getBusinessTasks(liveActivityEvents,
      intentRequest || intentRun?.status !== "running" ? intentRun : null, usrpLocation, orchestration, arrivedBusinessDispatches),
    [liveActivityEvents, intentRequest, intentRun, orchestration, usrpLocation, arrivedBusinessDispatches],
  );
  const currentIntent = intentRequest && intentRun?.status === "running" ? intentRun : null;
  const intentWorking = Boolean(intentRequest && (!intentRun || currentIntent));
  const intentPhase = currentIntent ? intentPhaseNames[currentIntent.phase] : "正在识别意图";
  const orchestratorWorking = Boolean(orchestratorRequest || currentIntent?.orchestration_request_id);
  const plan = getOrchestrationSnapshot(intentRun, orchestration);
  const replyId = intentRun?.request_id ?? null;
  const canClearReply = replyId && replyId !== clearedReplyId && !intentRequest && !orchestratorRequest
    && (intentRun?.status !== "running" || (plan && plan.status !== "running"));
  const latestTasks = plan?.plan_history.at(-1)?.tasks;
  const successfulTasks = latestTasks?.filter(task => plan?.task_statuses[task.task_id] === "succeeded").length;
  const isReceiving = (node: "network" | "knowledge") =>
    Boolean(currentIntent && signals.some(item => item.to === node && item.direction === "send"));
  const networkAgent = liveAgentSdrAgents?.network;
  const networkStatus = networkAgent
    ? networkAgent.connected ? "待命" : "未连接"
    : liveAgentSdrAgents ? "未配置" : "检测中";
  const activePlan = plan ?? currentIntent;
  const activeTasks = activePlan?.plan_history.at(-1)?.tasks;
  const agentWorking = (agent: "device_manager" | "knowledge", node: "network" | "knowledge") =>
    activeTasks
      ? activePlan?.status === "running"
        && activeTasks.some(task => task.agent === agent && activePlan.task_statuses[task.task_id] === "running")
      : isReceiving(node);
  const networkWorking = agentWorking("device_manager", "network");
  const knowledgeWorking = knowledge.agent.working || agentWorking("knowledge", "knowledge");
  const stage = orchestratorWorking ? "编排处理中"
    : intentWorking ? intentPhase
    : businessTasks.length ? "业务执行中" : "等待请求";
  const knowledgeMetric = (label: string) => knowledge.agent.metrics.find(metric => metric.label === label)?.value ?? "—";

  const submitKnowledgeSearch = () => { void knowledgeAnswer.submit(chatMessage, knowledgeSender, knowledgeModelProfile); };

  return (
    <div
      className={styles.shell}
      data-testid="command-center-root"
    >
      <div className={styles.gridBackdrop} aria-hidden="true" />

      {/* ─── Header ─── */}
      <header className={styles.header}>
        <AgentRegistryPanel />
        <div className={styles.brand}>
          <div className={styles.brandMark}>
            <Bot aria-hidden="true" />
          </div>
          <div>
            <div className={styles.brandTitle}>多智能体协同控制台</div>
            <div className={styles.brandSubtitle}>MULTI-AGENT COORDINATION CENTER</div>
          </div>
        </div>

        <div className={styles.headerActions}>
          <div className={styles.systemState}>
            <span
              className={`${styles.liveDot} ${hasStatusConnection ? "" : styles.liveDotOffline}`}
            />
            {hasStatusConnection ? "Agent_SDR 已连接" : "等待 Agent_SDR"}
          </div>
          <div className={styles.systemState}>
            <span
              className={`${styles.liveDot} ${risConnected ? "" : styles.liveDotOffline}`}
            />
            {risConnected ? "RIS 已连接" : "等待 RIS"}
          </div>
          <button className={styles.iconButton} type="button" aria-label="查看通知">
            <Bell />
            <span className={styles.notificationDot} />
          </button>
          <ThemeToggle className={styles.iconButton} />
        </div>
      </header>

      <main className={styles.main}>
        <div className={flow.workspace}>
          <section className={flow.canvas} aria-labelledby="flow-heading">
            <div className={flow.sectionHeading}>
              <h2 id="flow-heading">智能体协作网络</h2>
              <span><Clock3 aria-hidden="true" />{stage}</span>
            </div>
            <div className={flow.diagram} ref={diagram}>
              <CollaborationConnections diagram={diagram} signals={signals} onBusinessDispatchArrival={handleBusinessDispatchArrival} />
              <article className={flow.node} data-flow-node="intent" data-connected={intentConnected}
                data-active={intentWorking && !forwardedRun}>
                <div className={flow.nodeBody}>
                  <div className={flow.nodeHeading}><BrainCircuit aria-hidden="true" /><h3>意图识别智能体</h3></div>
                  <AgentMetrics items={[
                    ["意图类型", currentIntent?.intent ? intentTypeNames[currentIntent.intent.intent_type] : "待识别"],
                    ["分流路径", currentIntent?.handling_mode ? handlingModeNames[currentIntent.handling_mode] : "待识别"],
                  ]} />
                  <div className={flow.nodeFooter}>
                    <p className={flow.nodeStatus}>{intentConnected
                      ? intentWorking ? intentPhase : "待命"
                      : "未连接"}</p>
                  </div>
                </div>
              </article>

              <article className={flow.node} data-flow-node="orchestrator" data-connected={!!orchestratorHealth}
                data-active={orchestratorWorking}>
                <div className={flow.nodeBody}>
                  <div className={flow.nodeHeading}><ListTree aria-hidden="true" /><h3>编排智能体</h3></div>
                  <AgentMetrics items={[
                    ["计划子任务", latestTasks ? String(latestTasks.length) : orchestratorRequest ? "待规划" : "—"],
                    ["成功子任务", successfulTasks === undefined ? "—" : String(successfulTasks)],
                  ]} />
                  <div className={flow.nodeFooter}>
                    <p className={flow.nodeStatus}>{orchestratorHealth
                      ? orchestratorWorking ? "处理中" : "待命"
                      : "未连接"}</p>
                  </div>
                </div>
              </article>

              <article className={flow.node} data-flow-node="network" data-connected={networkAgent?.connected}
                data-active={networkWorking}>
                <div className={flow.nodeBody}>
                  <div className={flow.nodeHeading}><Network aria-hidden="true" /><h3>网络监管智能体</h3></div>
                  <AgentMetrics items={[
                    ["监管区域", "实验室1"],
                    ["设备状态", "暂无数据"],
                  ]} />
                  <div className={flow.nodeFooter}>
                    <p className={flow.nodeStatus}>{networkWorking ? "处理中" : networkStatus}</p>
                  </div>
                </div>
              </article>

              <article className={flow.node} data-flow-node="knowledge" data-connected={knowledge.agent.connected}
                data-active={knowledgeWorking}>
                <div className={flow.nodeBody}>
                  <div className={flow.nodeHeading}><BookOpenCheck aria-hidden="true" /><h3>知识智能体</h3></div>
                  <AgentMetrics items={[
                    ["知识切片", knowledgeMetric("切片数量")],
                    ["检索方式", knowledgeMetric("检索方式")],
                  ]} />
                  <div className={flow.nodeFooter}>
                    <p className={flow.nodeStatus}>{knowledge.agent.connected
                      ? knowledgeWorking ? "处理中" : "待命"
                      : "未连接"}</p>
                    <button
                      type="button" ref={knowledgePanelToggleRef}
                      className={flow.nodeAction}
                      aria-expanded={knowledgePanelOpen} aria-controls="knowledge-panel" aria-haspopup="dialog"
                      onClick={() => { if (knowledgePanelOpen) closeKnowledgePanel(); else setKnowledgePanelOpen(true); }}
                    >
                      {knowledgePanelOpen ? <PanelRightClose aria-hidden="true" /> : <PanelRightOpen aria-hidden="true" />}
                      知识交互
                    </button>
                  </div>
                  {knowledge.transfers.filter(transfer => transfer.peer.id === "external").slice(-1).map(transfer => (
                    <p key={transfer.id} role="status">{transfer.direction === "request" ? "外部请求" : "返回外部"} · {transfer.peer.name}</p>
                  ))}
                </div>
              </article>
              <div className={flow.businessPort} data-flow-node="business" aria-hidden="true" />
            </div>
            <div className={flow.legend} aria-label="连线说明">
              <span><i aria-hidden="true" />下发请求</span>
              <span data-kind="return"><i aria-hidden="true" />结果回传</span>
              <span data-kind="fault"><i aria-hidden="true" />调用异常</span>
            </div>

            <section className={flow.business} aria-labelledby="biz-heading">
              <div className={flow.sectionHeading}>
                <h2 id="biz-heading">Agent 业务服务层</h2>
                <span>{businessTasks.length} 个执行中</span>
              </div>
              <BusinessTopology tasks={businessTasks} />
            </section>
          </section>

          <section className={flow.inspector} aria-labelledby="tracking-heading">
            <div className={flow.sectionHeading}>
              <h2 id="tracking-heading">请求与结果</h2>
              <div className={flow.inspectorActions}>
                <TraceHistoryPanel buttonClassName={flow.panelAction}
                  currentTraceId={canClearReply && intentRun?.status !== "running" ? intentRun?.trace_id : null} />
                <button type="button" className={flow.panelAction} disabled={!canClearReply}
                  onClick={() => setClearedReplyId(replyId)}>
                  <Eraser aria-hidden="true" />清除回复
                </button>
              </div>
            </div>
            <IntentPanel onRunningChange={handleIntentRunning} onOrchestrationRun={setForwardedRun}
              onRunChange={handleIntentRunChange} onConnectionChange={setIntentConnected} clearedReplyId={clearedReplyId} />
            <OrchestratorPanel forwardedRun={forwardedRun} onRunningChange={setOrchestratorRequest}
              onHealthChange={setOrchestratorHealth} onSnapshot={setOrchestration} clearedReplyId={clearedReplyId}
              fallbackResult={intentRun?.orchestration_request_id && intentRun.status !== "running" ? intentRun : null} />
          </section>
        </div>

        {(!knowledge.agent.connected || !eventStreamConnected) && (
          <footer className={styles.footer}>
            {!knowledge.agent.connected && <span>
              <CheckCircle2 aria-hidden="true" />
              {hasStatusConnection
                ? "Agent_SDR 状态接口运行正常"
                : eventStreamConnected
                  ? "业务事件接收正常，状态接口未连接"
                  : "Agent_SDR 当前未连接"}
            </span>}
            {!eventStreamConnected && <span>
              {eventReceiverConnected
                ? "事件接收器已就绪 · 等待 Agent_SDR 主动上报"
                : "事件接收器未连接"}
            </span>}
          </footer>
        )}
      </main>

      {knowledgePanelOpen ? (
        <aside
          id="knowledge-panel"
          ref={knowledgePanelRef}
          className={styles.ragPanel}
          role="dialog"
          aria-modal="false"
          aria-labelledby="knowledge-panel-title"
          tabIndex={-1}
        >
          <div className={styles.ragPanelHeader}>
            <button
              type="button"
              className={styles.ragPanelDragHandle}
              aria-label="移动知识面板"
              title="按住标题栏拖动，也可用方向键移动"
              {...knowledgePanelDrag}
            >
              <span className={styles.ragPanelHeaderIcon}><BrainCircuit aria-hidden="true" /></span>
              <span id="knowledge-panel-title" className={styles.ragPanelTitle}>知识智能体</span>
              <GripHorizontal className={styles.ragPanelGrip} aria-hidden="true" />
            </button>
            <button
              className={styles.ragPanelClose}
              type="button"
              aria-label="关闭交互面板"
              onClick={closeKnowledgePanel}
            >
              <X aria-hidden="true" />
            </button>
          </div>
          <KnowledgeQueryContent tab={knowledgeTab} onTab={setKnowledgeTab}
            question={chatMessage} onQuestion={setChatMessage} sender={knowledgeSender} onSender={setKnowledgeSender}
            modelProfile={knowledgeModelProfile} onModelProfile={setKnowledgeModelProfile}
            result={knowledgeAnswer.result} busy={knowledgeAnswer.busy} error={knowledgeAnswer.error}
            onSubmit={submitKnowledgeSearch} />
          <div className={styles.ragPanelStatus} role="status" aria-live="polite">
            <span aria-hidden="true" />
            {controlStatus}
          </div>
        </aside>
      ) : null}

    </div>
  );
}
