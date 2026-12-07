中文 | [English](development.en.md)

# 开发与 HTTP 接口

安装和启动步骤见[快速上手](../README.md)，环境变量和数据路径见[运行与配置](configuration.md)。

## 代码入口

| 目录 | 内容 |
| --- | --- |
| `src/` | React、TypeScript 与 Vite 单页应用，使用 URL hash 路由 |
| `server/` | Node.js HTTP 服务，提供页面、JSON API、SSE 与 MCP，负责执行编排和 SQLite 持久化 |
| `shared/` | 前后端共用的类型、Zod 校验和业务规则 |
| `tests/` | 纯逻辑测试、接口与工作流集成测试、浏览器端到端测试 |

按功能定位代码、了解关键业务规则和帮助文档更新要求，见[项目开发指引](../AGENTS.md)。

## 开发与验证

开发模式下，Vite 提供前端热更新。修改 `server/` 或 `shared/` 中的 TypeScript 后，开发服务会等执行中和排队的任务及写入结束，再自动重启并重新加载浏览器页面。

| 命令 | 用途 |
| --- | --- |
| `pnpm build` | TypeScript 类型检查和 Vite 构建 |
| `node --test tests/run-summary.test.ts tests/run-text.test.ts tests/plan-summary.test.ts` | 运行纯逻辑测试示例 |
| `pnpm test` | 运行接口与工作流回归，使用模拟 CLI 覆盖握手、认证、会话配置和交互 |
| `pnpm test:browser` | 使用 Playwright 和本机浏览器验证界面流程 |

服务的启动和重启由用户操作。两条集成测试命令也由用户运行，因为测试辅助函数会启动临时 Front Day 服务。CI 在 Windows、macOS 和 Ubuntu 上执行构建与后端回归。[测试辅助函数](../tests/support.ts) · [CI 配置](../.github/workflows/engine-matrix.yml)

## HTTP 接口

界面通过同源 `/api` 调用本机服务。下表列出常用路由，完整处理逻辑和请求校验见[服务端路由](../server/http/api.ts)及[共享校验规则](../shared/schemas.ts)。

| 方法与路径 | 用途 |
| --- | --- |
| `GET /api/ping`、`GET /api/catalog` | 检查服务，或读取项目、迭代、要素、执行器与模板等目录数据 |
| `GET /api/directories?path=&files=1` | 浏览目录，可包含文件 |
| `POST /api/config/:kind`、`PUT/DELETE /api/config/:kind/:id` | 新建、编辑或删除项目、迭代、要素、账户、引擎、模板等配置 |
| `PATCH /api/config/projects/:id`、`PATCH /api/config/iterations/:id` | 更新项目或迭代的归档等状态 |
| `GET /api/config/plan-items`、`GET /api/config/plan-day-marks` | 读取计划项和日期标记 |
| `GET/PUT /api/workspaces/:id`、`POST/DELETE /api/workspaces/:id/connection` | 读取或保存共享设置，生成或撤销手动 MCP 连接 |
| `GET /api/engines/:id/health?projectId=…` | 检查本机引擎连接，`projectId` 可选 |
| `GET/POST /api/model-apis`、`PUT/DELETE /api/model-apis/:id` | 管理厂商 API 配置 |
| `POST /api/model-apis/:id/health` | 检查厂商 API Key 和模型 |
| `GET/PUT /api/preferences`、`GET/PUT/POST /api/prompt-optimizer` | 读取或更新偏好，管理提示词优化和生成优化稿 |
| `GET/POST /api/runs`、`GET/PUT /api/runs/:id` | 列出、新建或保存任务，读取详情时已归档任务返回恢复所需概要 |
| `GET /api/runs/page`、`GET /api/runs/:id/related` | 分页读取任务记录和当前续改链 |
| `GET /api/runs/recent-groups?projectId=…&iterationId=…&limit=…` | 按会话读取项目或迭代的最近任务。每组返回会话来源、范围内的最近任务和分支数。迭代可省略，默认返回 5 组 |
| `POST /api/config/plan-items/reorder` | 传入同一开始日期的全部计划 ID，按数组顺序一次保存。计划集合已变化时返回 409 |
| `GET /api/runs/:id/context-difference` | 查看待开始任务的资料差异 |
| `GET /api/runs/:id/session-context-usage` | 读取续接会话最近上报的上下文用量，缺少上报时按已记录历史估算 |
| `GET /api/runs/:id/context/:entryId?stage=N` | 按需读取上下文条目全文，`stage` 从 0 开始 |
| `GET/PUT /api/runs/:id/prompt?stage=N` | 预览、保存或恢复自动生成的阶段提示词 |
| `POST /api/runs/:id/optimize-prompt?stage=N` | 为当前提示词正文生成优化建议 |
| `POST /api/runs/:id/{start,advance,stop,retry,archive,unarchive,approval,followup}` | 开始、放行、停止、重试、归档、恢复、切换授权模式或追加消息 |
| `POST /api/runs/:id/interactions/:requestId` | 回复审批、提问或表单请求 |
| `GET /api/runs/:id/events` | 订阅任务 SSE 事件流 |

### SSE 与请求限制

SSE 使用事件的 `seq` 作为事件 ID。断线重连时携带 `Last-Event-ID` 请求头或 `after` 查询参数，服务会从指定序号之后补发已保存的事件。待发送缓冲超过 4 MiB 时，服务会关闭当前连接。

服务校验 `Host`、`Origin` 和 `Sec-Fetch-Site`。常规 JSON 请求体上限为 2 MB，新建和编辑任务的请求会另计内联图片额度。构建模式启用 CSP 等响应头，限制可载入资源和嵌入页面的来源。[服务端实现](../server/index.ts) · [图片额度](../shared/goal-images.ts)
