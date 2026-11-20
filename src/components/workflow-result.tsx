import { RefreshCw } from "lucide-react";
import { IntentSummary } from "@/components/intent-summary";
import { handlingModeNames, isIntentAnalysis } from "@/lib/integrations/intent";
import { orchestratorAgentNames, orchestratorStatusNames, type OrchestratorResult } from "@/lib/integrations/orchestrator";
import styles from "./orchestrator-panel.module.css";

export function WorkflowResult({ result, showIntent = true }: { result: OrchestratorResult; showIntent?: boolean }) {
  const tasks = result.plan_history.slice(-1)[0]?.tasks ?? [];
  return <div className={styles.result} aria-live="polite" data-testid="workflow-result">
              <div className={styles.resultHeading}>
                <strong>{orchestratorStatusNames[result.status] ?? result.status}</strong>
                <small title={result.request_id}>请求 {result.request_id}</small>
              </div>
              <p className={styles.answer}>{result.final_answer}</p>
              {result.error ? <p className={styles.error} role="alert">{result.error}</p> : null}
              {showIntent && result.handling_mode && Object.hasOwn(handlingModeNames, result.handling_mode) ? (
                <p className={styles.routeBadge}>本次处理路径：{handlingModeNames[result.handling_mode]}</p>
              ) : null}
              {showIntent && isIntentAnalysis(result.intent) ? <details className={styles.intentDetails}>
                <summary>查看本次意图识别</summary>
                <IntentSummary intent={result.intent} />
              </details> : null}
              {result.clarification_questions?.length ? <ul className={styles.clarification}>
                {result.clarification_questions.map((question, index) => <li key={index}>{question}</li>)}
              </ul> : null}
              {result.status === "needs_clarification" ? <p className={styles.hint}>请在上方任务框中补充信息后重新提交。</p> : null}
              {tasks.length ? <ol className={styles.tasks}>{tasks.map((task) => {
                const attempts = result.results[task.task_id] ?? [];
                const latest = attempts.slice(-1)[0]?.result;
                const knowledge = latest?.data.answer ?? latest?.data.knowledge;
                return (
                  <li key={task.task_id}>
                    <div className={styles.taskHeading}>
                      <strong>{orchestratorAgentNames[task.agent] ?? task.agent}</strong>
                      <span>{task.agent === "ris" && latest?.data.response_received === true ? "回复已收到" : orchestratorStatusNames[result.task_statuses[task.task_id]] ?? result.task_statuses[task.task_id]}</span>
                    </div>
                    <p>{task.description}</p>
                    {typeof knowledge === "string" ? <div className={styles.answer}>{knowledge}</div> : null}
                    {latest ? <details><summary>查看执行结果{attempts.length > 1 ? `（${attempts.length} 次尝试）` : ""}</summary>
                      {attempts.map((attempt) => <pre key={attempt.attempt}>{JSON.stringify(attempt.result, null, 2)}</pre>)}
                    </details> : null}
                  </li>
                );
              })}</ol> : null}
              {result.reviews.length ? <details className={styles.reviews}>
                <summary><RefreshCw aria-hidden="true" />查看执行复盘</summary>
                <ol>{result.reviews.map((review, index) => <li key={index}>{review.reason}</li>)}</ol>
              </details> : null}
  </div>;
}

export function WorkflowReply({ result }: { result: OrchestratorResult }) {
  const tasks = result.plan_history.at(-1)?.tasks ?? [];
  const replies = tasks.flatMap(task => {
    const data = result.results[task.task_id]?.at(-1)?.result.data;
    const text = data?.answer ?? data?.knowledge;
    return typeof text === "string" && text.trim() && !result.final_answer.includes(text) ? [text] : [];
  });
  const text = [...new Set([result.final_answer || result.error, ...replies].filter(Boolean))].join("\n\n");
  if (!text) return null;
  return <div className={styles.inlineReply} aria-live="polite">
    <span>{result.status === "needs_clarification" ? "需要补充" : "回复"}</span>
    <p>{text}</p>
  </div>;
}
