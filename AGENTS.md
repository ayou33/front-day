# OctoDay 项目指引

本文件适用于整个仓库。OctoDay 是本机项目知识库和 Agent 工作台。用户登记项目目录，维护项目和迭代的背景与要素，再通过本机 Agent 或厂商 API 执行任务，回看运行记录并继续修改。

使用 Node.js 24+ 和 pnpm。前端是 React、TypeScript 和 Vite，使用 URL hash 路由。Node.js 服务通过 HTTP 提供页面和 API，通过 SSE 推送任务事件，默认只监听 `127.0.0.1:4317`。共用类型和 Zod 校验在 `shared/`。SQLite 数据默认保存在仓库的 `.octoday/`，本机偏好默认保存在 `.octoday.preferences.json`。

## 开发与验证

- **严禁私自新建或重启 OctoDay 服务**：任何任务都不得自行启动、重启 OctoDay 的开发或生产服务（包括 `pnpm octoday dev`、`pnpm dev`、`node server/index.ts`、后台任务或脚本拉起等任何方式）。如确实有必要启动/重启服务（例如验证服务端改动），只在结果中说明原因和需要的操作，交由用户自行处理。
- 使用 `pnpm build` 检查类型和构建。可用 `node --test` 执行所改模块的纯逻辑测试，例如 `tests/run-summary.test.ts`、`tests/run-text.test.ts` 和 `tests/plan-summary.test.ts`。
- `pnpm test` 和 `pnpm test:browser` 都包含通过 [测试辅助函数](tests/support.ts) 启动临时 OctoDay 服务的集成测试。如需运行这类测试，在结果中说明验证目的和命令，交由用户执行。

## 按功能定位代码

| 功能 | 首先查看 |
| --- | --- |
| 页面入口和请求 | [App.tsx](src/App.tsx) 管理工作台布局和页面加载，[routes.ts](src/routes.ts) 定义 Hash 路由，[useWorkspaceData.ts](src/useWorkspaceData.ts) 管理全局数据，[api.ts](src/api.ts) 封装前端请求。[server/http/api.ts](server/http/api.ts) 负责路由，[server/http/respond.ts](server/http/respond.ts) 提供 HTTP 与 SSE。[contracts.ts](shared/contracts.ts) 和 [schemas.ts](shared/schemas.ts) 定义数据契约和入参约束。 |
| 项目、迭代和要素 | [ProjectsView.tsx](src/catalog/ProjectsView.tsx) 负责界面，[storage/index.ts](server/storage/index.ts) 负责持久化、迁移和生命周期，[context.ts](shared/context.ts) 定义资料选取规则。 |
| 创建和执行任务 | [TaskDialog.tsx](src/tasks/TaskDialog.tsx) 收集目标和执行设置，[run/workflow.ts](server/run/workflow.ts) 编排阶段、审批、提问与重试，[run/prompt.ts](server/run/prompt.ts) 组装提示词。 |
| Agent、API 和凭据 | [executors/local/connections.ts](server/executors/local/connections.ts) 检查本机引擎，[executors/local/session.ts](server/executors/local/session.ts) 编排本机会话，[executors/local/transports/](server/executors/local/transports/) 区分 ACP 与 Codex App Server，[executors/api/session.ts](server/executors/api/session.ts) 处理厂商 API 执行，[executors/api/transports/](server/executors/api/transports/) 区分厂商线协议，[resources/index.ts](server/resources/index.ts) 处理要素读取和账户鉴权。 |
| 任务详情、续改和记录 | [RunView.tsx](src/run/RunView.tsx) 组织详情，[useRun.ts](src/run/useRun.ts) 合并初始快照与 SSE 更新，[run/conversation-branches.ts](server/run/conversation-branches.ts) 组织会话与分支，[TaskHistory.tsx](src/tasks/TaskHistory.tsx) 展示按会话归并的任务记录。 |
| 跨 GUI 共享 | [WorkspaceSharing.tsx](src/catalog/WorkspaceSharing.tsx) 负责设置，[workspace/sharing.ts](server/workspace/sharing.ts) 解析目录和迭代，[workspace/mcp.ts](server/workspace/mcp.ts) 注册工具，[workspace/tasks.ts](server/workspace/tasks.ts) 限定任务读取范围，[workspace/mcp-setup.ts](server/workspace/mcp-setup.ts) 合并客户端配置。 |
| 月历计划 | [PlansView.tsx](src/plans/PlansView.tsx) 管理页面与操作，[plans.ts](shared/plans.ts) 定义日期和状态规则，[plan-calendar.ts](src/plans/plan-calendar.ts) 负责排版和日期移动。 |
| 共用组件和偏好 | [components/](src/components/) 存放通用界面组件，[rich-text/](src/rich-text/) 存放富文本渲染和编辑组件，[preferences/](src/preferences/) 存放偏好页面和主题逻辑。 |
| 样式与帮助 | [styles.css](src/styles.css) 汇总全局样式，各模块复用 `src/styles/` 的设计变量和组件样式。功能说明见 [HelpView.tsx](src/HelpView.tsx)，部署说明见[运行与配置](docs/configuration.md)，接口概览见[开发与 HTTP 接口](docs/development.md)。 |

## 关键业务规则

- 项目保存长期背景和通用要素，迭代补充当期范围。界面的「要素」对应代码中的 `Resource` 和 `resources`。每个项目最多一个激活迭代，没有激活迭代时新建的迭代自动激活。归档保留历史，恢复迭代后可按需激活。归档项目仍可通过已有 MCP 连接读取资料和历史，新建任务需要先恢复项目。
- 一个 `Run` 是一次任务提交，由一个或多个阶段组成。同阶段重试会增加尝试记录，同一 Agent 会话也可以追加多轮消息。续改产生关联的 `Run`，任务历史按续改链归并。计划项独立管理排期，不触发 Agent 执行。
- 已保存待开始的任务有初次保存的上下文，开始时使用最新项目、迭代和要素配置，并保留手动保存的提示词。厂商 API 的资料发送范围由 [task-context.ts](shared/task-context.ts) 和服务端执行逻辑共同落实。修改字段时一起核对请求校验、存储兼容和 UI。
- MCP 按登记目录或其 Git worktree 解析工作区。工作区可跟随激活迭代、指定迭代或仅共享项目资料。查询任务时再匹配项目、工作区及共享迭代。自动接入当前覆盖 Cursor 和 Claude Code，Codex 通过手动配置接入。

## 功能更新必须同步帮助文档

每次新增、修改或移除功能，都必须在同一次改动中同步更新应用内「帮助」（[`src/HelpView.tsx`](src/HelpView.tsx)）。更新相关章节，确保入口名称、操作步骤、默认行为和适用条件与实际功能一致。功能和帮助文档都更新后，才算完成本次功能改动。
