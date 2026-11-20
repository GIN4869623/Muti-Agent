import { test } from 'node:test';
import assert from 'node:assert/strict';
import ts from 'typescript';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
const dir = mkdtempSync(join(process.cwd(), '.ris-render-'));
const compile = file => ts.transpileModule(readFileSync(new URL(file, import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX },
}).outputText;
writeFileSync(join(dir, 'names.cjs'), compile('../src/lib/integrations/orchestrator.ts'));
writeFileSync(join(dir, 'result.cjs'), compile('../src/components/workflow-result.tsx')
  .replaceAll('require("@/components/intent-summary")', '({IntentSummary: () => null})')
  .replaceAll('require("@/lib/integrations/intent")', '({handlingModeNames: {direct: "直接调用"}, isIntentAnalysis: () => false})')
  .replaceAll('require("@/lib/integrations/orchestrator")', 'require("./names.cjs")')
  .replaceAll('require("./orchestrator-panel.module.css")', '({default: {}})'));
const require = createRequire(import.meta.url);
const { WorkflowResult } = require(join(dir, 'result.cjs'));
rmSync(dir, { recursive: true, force: true });
const result = {
  request_id: 'req-ris-test', status: 'succeeded', final_answer: '已收到回复',
  handling_mode: 'direct', error: null, plan_history: [{version: 1, tasks: [{task_id: 'ris_reply', agent: 'ris', description: 'RIS测试'}]}],
  results: {ris_reply: [{attempt: 1, result: {status: 'succeeded', summary: '摘要', data: {answer: 'RIS原文回答\n第二行<script>test</script>', response_received: true}, error: null}}]},
  task_statuses: {ris_reply: 'succeeded'}, reviews: [],
};
test('both shared result panels show the complete RIS text without expanding technical details', () => {
  const html = renderToStaticMarkup(React.createElement(WorkflowResult, {result}));
  assert.match(html, /RIS 智能体/);
  assert.match(html, /回复已收到/);
  assert.match(html.split('<details>')[0], /RIS原文回答\n第二行&lt;script&gt;test&lt;\/script&gt;/);
  assert.doesNotMatch(html, /<script>test<\/script>/);
});
test('knowledge replies continue to display in the same result panels', () => {
  const knowledge = structuredClone(result);
  knowledge.plan_history[0].tasks[0].agent = 'knowledge';
  knowledge.results.ris_reply[0].result.data = {knowledge: '原有知识回答'};
  assert.match(renderToStaticMarkup(React.createElement(WorkflowResult, {result: knowledge})), /原有知识回答/);
});
