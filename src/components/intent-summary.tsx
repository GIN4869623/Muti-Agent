import { executionModeNames, handlingModeNames, intentTypeNames, type IntentAnalysis } from "@/lib/integrations/intent";
import styles from "./orchestrator-panel.module.css";

const targetNames: Record<string, string> = { usrp: "USRP", ris: "RIS", generic_managed_device: "受管设备" };
const parameterNames: Record<string, string> = {
  waveform: "波形", center_frequency_hz: "中心频率", sample_rate_sps: "采样率",
  gain_db: "增益", duration_seconds: "持续时间",
};

export function IntentSummary({ intent, handlingMode }: { intent: IntentAnalysis; handlingMode?: IntentAnalysis["handling_mode"] }) {
  return (
    <div className={styles.intentSummary}>
      <dl className={styles.intentFacts}>
        <div><dt>请求类型</dt><dd>{intentTypeNames[intent.intent_type]}</dd></div>
        <div><dt>处理路径</dt><dd>{handlingModeNames[handlingMode ?? intent.handling_mode]}</dd></div>
        <div><dt>目标设备</dt><dd>{intent.target_type ? targetNames[intent.target_type] ?? intent.target_type : "未限定"}</dd></div>
        <div><dt>操作方式</dt><dd>{executionModeNames[intent.execution_mode]}</dd></div>
      </dl>
      {intent.reason ? <p className={styles.intentReason}>{intent.reason}</p> : null}
      {intent.needs_clarification ? (
        <p className={styles.clarification}>
          需要补充信息{intent.missing_parameters.length ? `：${intent.missing_parameters.map(name => parameterNames[name] ?? name).join("、")}` : "，请完善请求后重新提交"}。
        </p>
      ) : null}
      <details className={styles.intentDetails}>
        <summary>查看结构化意图</summary>
        <pre>{JSON.stringify(intent, null, 2)}</pre>
      </details>
    </div>
  );
}
