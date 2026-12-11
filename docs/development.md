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

服务的启动和重启由用户操作。两条集成测试命令也由用户运行，因为测试辅助函数会启动临时 OctoDay 服务。CI 在 Windows、macOS 和 Ubuntu 上执行构建与后端回归。[测试辅助函数](../tests/support.ts) · [CI 配置](../.github/workflows/engine-matrix.yml)

### 真实执行器发布回归

在已启动并加载待验收代码的 OctoDay 服务上运行。默认检查 Codex 和 Cursor 的连接及认证状态。通过 `--api` 选择实际配置的厂商 API 时，连接检查会向该厂商发送短测试消息。

```sh
node scripts/release-smoke.ts --api api:deepseek
node scripts/release-smoke.ts --execute --api api:deepseek
```

`--execute` 会创建独立的合成项目和临时流水线模板，验证新建和待开始任务的启动检查、资料读取、阶段放行时的补充消息、SSE 断点续读、测试退出码及验证证据。本机执行器使用原会话续接，厂商 API 使用交接续改。脚本只提交合成资料，厂商请求使用所选配置的配额。成功的合成项目会归档，失败的项目保留以便从任务详情定位，临时模板会在运行结束后删除。可用 `--port`、`--codex` 和 `--cursor` 指定非默认实例或引擎配置 ID。

服务重启中的恢复是单独的验收场景。需要由操作人使用隔离测试项目，在任务运行且有排队补充时重启服务，回到任务详情确认现场、未发送的补充和未确认送达的记录，再尝试续接或交接。发布检查脚本连接现有进程，不触发重启。

### 发布基线与现场验收

使用同一台机器、同一个已完成的长任务 ID 和同一个大型工作区复跑以下步骤。记录版本、样本数和脚本输出，便于和前一版比较。

1. 用户启动待发布服务后，运行上面的真实执行器回归脚本。
2. 运行基线脚本。将示例里的任务 ID 和目录替换为真实样本。

```sh
node scripts/release-baseline.ts --run TASK_ID --workspace "/path/to/workspace" --samples 3 --browser
```

`--run` 对服务所用数据库作只读查询，记录历史事件量、详情摘要体积、概览回放条数和当前轮事件量。`--browser` 需要服务已加载按需读取接口，会用独立 Chromium 页面测量从导航开始到「变更与验证」可见的耗时。`--workspace` 只读工作区，记录建立快照、复用快照核对所花的时间和期间的变更数。工作区扫描期间有改动时，先记录变更数，性能对比使用稳定工作区的结果。

每次运行都会用临时数据库测量备份和恢复，其中包含合成任务历史及加密凭据样本。输出包含每项的中位数、最大值、样本数和样本规模。仅运行恢复基线时可直接执行 `node scripts/release-baseline.ts`。

3. 在隔离项目发起一条只读长任务，执行中提交一条「下一轮处理」消息，确认它仍在队列。由操作人重启服务，再打开同一任务，核对中断阶段、已保存的文件和测试证据、未发送的补充。若有「结果待确认」的消息，先回看原会话。继续原会话或用交接开启新会话后，确认保留的补充可手动加入目标。
4. 在「设置 → 存储管理」对隔离数据执行一次「创建备份」和「准备恢复副本」。核对新目录、项目和任务数量，使用恢复副本的偏好文件启动时检查项目、历史及模板。保留原数据目录，以便恢复演练结束后切回。

首次记录以结果为基线。后续若首开、核对或恢复耗时变慢，先用相同任务、文件范围和样本规模复测，再定位具体环节。

## HTTP 接口

界面通过同源 `/api` 调用本机服务。下表列出常用路由，完整处理逻辑和请求校验见[服务端路由](../server/http/api.ts)及[共享校验规则](../shared/schemas.ts)。

| 方法与路径 | 用途 |
| --- | --- |
| `GET /api/ping`、`GET /api/catalog` | 检查服务，或读取项目、迭代、要素、执行器与模板等目录数据 |
| `GET /api/directories?path=&files=1` | 浏览目录，可包含文件 |
| `POST /api/config/:kind`、`PUT/DELETE /api/config/:kind/:id` | 新建、编辑或删除项目、迭代、要素、账户、引擎、模板等配置 |
| `PATCH /api/config/projects/:id`、`PATCH /api/config/iterations/:id` | 更新项目或迭代的归档等状态 |
| `DELETE /api/config/projects/:id` | 永久删除已归档项目及其关联数据。JSON 请求传入准确的 `name` 和当前 `archivedAt` 用于确认 |
| `GET /api/config/plan-items`、`GET /api/config/plan-day-marks` | 读取计划项和日期标记 |
| `GET/PUT /api/workspaces/:id`、`POST/DELETE /api/workspaces/:id/connection` | 读取或保存共享设置，生成或撤销手动 MCP 连接 |
| `GET /api/engines/:id/health?projectId=…` | 检查本机引擎连接，`projectId` 可选 |
| `GET/POST /api/model-apis`、`PUT/DELETE /api/model-apis/:id` | 管理厂商 API 配置 |
| `POST /api/model-apis/:id/health` | 检查厂商 API Key 和模型 |
| `GET/PUT /api/preferences`、`GET/PUT/POST /api/prompt-optimizer` | 读取或更新偏好，管理提示词优化和生成优化稿 |
| `GET /api/experiences`、`GET /api/experiences/pending-count` | 读取经验库，或读取待确认经验数量，用于侧栏菜单标识 |
| `GET/POST /api/runs`、`GET/PUT /api/runs/:id` | 列出、新建或保存任务，读取详情时已归档任务返回恢复所需概要 |
| `GET /api/runs/page`、`GET /api/runs/:id/related` | 分页读取任务记录和当前续改链 |
| `GET /api/runs/recent-groups?projectId=…&iterationId=…&limit=…` | 按会话读取项目或迭代的最近任务。每组返回会话来源、范围内的最近任务和分支数。迭代可省略，默认返回 5 组 |
| `GET /api/runs/recent-groups?scope=overview&limit=3` | 一次读取所有未归档项目的近期任务，按项目 ID 分组，返回任务标题和最新一轮 ID。每个项目默认 3 条，最多 5 条 |
| `GET /api/plans/calendar?startDate=…&endDate=…` | 一次读取日期范围内的手动计划、迭代排期、项目直属任务、日期标记和涉及的同日排序 |
| `GET /api/plans/task-candidates?projectId=…` | 分页读取尚未排期的项目直属任务原始会话，支持 `query` 和 `cursor` |
| `POST /api/plans/tasks/:id`、`POST /api/plans/iterations/:id` | 为未排期对象首次写入排期。传入项目 ID、起止日期、排期状态及可选备注。对象已有排期时返回 409 |
| `POST /api/plans/order` | 按 `{ date, ids }` 保存同一开始日期的混合顺序，返回合并后的顺序。未参与的同日条目保留位置 |
| `POST /api/config/plan-items/reorder` | 兼容旧手动排序。传入该日所有手动计划 ID，返回按新顺序排列的手动计划。计划集合已变化时返回 409 |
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
