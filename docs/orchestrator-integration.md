# 意图入口与编排跟踪

网页从“意图识别智能体 → 提交请求”发起业务。请求识别一次后自动执行：

- 明确任务：意图服务直接调用对应业务适配器，不请求编排服务。
- 固定流程：意图服务执行已有业务流程，不做动态规划。
- 动态任务：意图服务通过 HTTP 将请求、已识别意图和同一请求编号转交编排服务。
- 缺少参数或不支持的任务：返回澄清或拒绝，不执行任何业务调用。

“协同编排智能体 → 编排跟踪”只显示实际转交的动态任务，自动使用同一请求编号跟踪，
不需要用户再次提交，也不会重新调用意图分析。

## 配置与启动

103 的 `.env.local`：

```dotenv
INTENT_API_URL=http://192.168.1.106:18003
ORCHESTRATOR_API_URL=http://192.168.1.106:18002
ORCHESTRATOR_API_TOKEN=<与后端编排服务一致的密钥>
# 意图服务若使用独立密钥，在此设置 INTENT_API_TOKEN；否则复用上面的密钥。
INTENT_API_TIMEOUT_MS=10000
```

密钥只用于 Next.js 服务端，不使用 `NEXT_PUBLIC_`。意图请求在后端异步处理，
上述超时仅约束提交、健康检查和状态查询，不限制整个模型生成过程。

106 同时运行 `./serve-intent` 和 `./serve-orchestrator`。
意图服务必须配置 `ORCHESTRATION_SERVICE_URL=http://192.168.1.106:18002`，
并使用正确的 `ORCHESTRATOR_API_TOKEN` 转交动态任务。
业务智能体仍沿用后端现有配置，前端不会把 Fake 模拟数据解释为真实设备状态。

## 网页代理

- `GET /api/integrations/intent`：代理意图服务 `/health`。
- `POST /api/integrations/intent`：只转发 `{"request":"任务文本"}` 到 `/api/intent/runs`，返回 202。
- `GET /api/integrations/intent?request_id=...`：查询意图入口的处理阶段、分流目标和完整业务结果。
- `GET /api/integrations/orchestrator`：独立检查编排服务健康状态。
- `GET /api/integrations/orchestrator?request_id=...`：跟踪已被意图服务转交的动态任务。

网页不能传入识别结果或指定业务智能体，服务端始终重新从原始请求识别一次。
意图服务调用编排 `/api/orchestrator/dispatch` 时才携带已识别意图；编排端验证后直接规划，
不再反向调用意图服务。旧的编排 POST 代理保留兼容，但页面不会用它重复提交任务。

状态记录保存在服务内存，各保留最近 20 条。超时、页面关闭或服务重启后，
需要先核查原请求状态，不自动重新提交，以免业务操作重复执行。

## 验证

```bash
npm run typecheck
node --test tests/*.test.mjs
npm run lint
```
