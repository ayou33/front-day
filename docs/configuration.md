中文 | [English](configuration.en.md)

# 运行与配置

从安装到执行首个任务见[快速上手](../README.md)。

## 启动方式

在 OctoDay 仓库根目录运行。两种方式都需要 Node.js 24+、pnpm 和已安装的依赖（`pnpm install`）。

| 用途 | 命令 |
| --- | --- |
| 开发 | `pnpm octoday dev` |
| 运行构建结果 | 先运行 `pnpm build`，再运行 `pnpm octoday start` |

服务只监听 `127.0.0.1`，默认端口是 `4317`。工作台采用本机单用户模式，请在本机访问。使用构建结果时，更新代码后需重新构建并重启服务。

使用 `pnpm octoday --help` 可查看命令。如果已把项目的可执行命令链接到 PATH，也可直接运行 `octoday`。已有的 `pnpm dev`、`pnpm start` 和 `pnpm storage:compact` 仍可使用。

### 环境变量

在启动 OctoDay 的终端中设置。

| 变量 | 默认值 | 用途 |
| --- | --- | --- |
| `OCTODAY_PORT` | `4317` | 本机 HTTP 端口 |
| `OCTODAY_DATA_DIR` | 仓库的 `.octoday/` | 默认数据目录。偏好文件已有数据目录时，优先使用保存的值 |
| `OCTODAY_PREFERENCES_FILE` | 仓库的 `.octoday.preferences.json` | 本机偏好文件路径 |
| `OCTODAY_BROWSER` | 查找常见安装路径 | 浏览器测试使用的 Chrome、Chromium 或 Edge 可执行文件 |

从旧版原地升级时，会继续读取已有的 `.front-day/` 数据库、密钥和 `.front-day.preferences.json` 偏好。新文件和旧文件同时存在时，默认优先使用新路径，保存的 `dataDirectory` 仍优先于默认数据目录。旧版的 `FRONT_DAY_*` 环境变量继续兼容，同一选项使用新旧变量时以 `OCTODAY_*` 为准。已配置的 MCP 连接与浏览器偏好可以继续使用。

## 本机 Agent

在「引擎与 API」管理本机 CLI。OctoDay 从 `PATH` 和常见安装目录发现 CLI，也可填写可执行文件的绝对路径。使用启动工作台的同一系统账户登录 CLI，再点「检查连接」。需要检查项目内的模型和模式配置时，在「连接检查目录」选择已登记的项目。

| 引擎 | OctoDay 使用的入口 | 登录命令 |
| --- | --- | --- |
| Cursor | `agent acp` | `agent login` |
| Codex | `codex app-server --listen stdio://` | `codex login` |
| Claude Code | Claude Agent ACP 适配器 `claude-agent-acp` | `claude auth login` |
| GitHub Copilot | 支持 ACP 的 CLI，使用 `copilot --acp --stdio` | `copilot login` |
| OpenCode | `opencode acp` | `opencode auth login`，并在 OpenCode 中配置可用模型 |
| Antigravity | 单独安装 [Antigravity CLI](https://antigravity.google/docs/cli/acp/) 1.5.0 或更新版本，使用 `agy acp` | `agy acp --login` |

入口、安装指引和状态检查命令由引擎配置定义。Codex 使用原生 App Server，其余引擎通过 ACP SDK 连接。[引擎指引配置](../shared/engines.ts) · [连接实现](../server/executors/local/connections.ts)

- 终端已登录但检查失败时，核对系统账户、CLI 路径和启动终端的环境。Codex 使用启动环境中配置的 `CODEX_HOME`，Windows 上未设置时会尝试使用当前用户已有的 `~/.codex`。
- 模型留空时沿用 CLI 的选择。Cursor 还支持 Auto 和自定义模型 ID。连接检查可验证会话建立和配置应用，实际生成能力可以用小任务确认。
- 自动选择优先使用已连接且认证就绪的引擎，其次尝试已建立会话但认证待确认的引擎。在任务或「设置」中指定执行器可固定选择。

## 厂商 API

在「引擎与 API → 配置厂商 API」选择厂商、模型和用途，填写 API Key 后保存。可选预设模型或填写自定义模型 ID，同一厂商可以分别保存多组命名配置。「检查 API 连接」会发送一条简短测试消息，用于检查认证、模型、配额与网络，可能产生少量用量。[厂商与模型预设](../shared/prompt-optimizer.ts)

用于任务或流水线时，选择包含任务执行的用途。开启提示词优化后，可选用支持优化的配置。删除优化功能正在使用的 API 配置会自动关闭优化。[资料发送与提示词优化](task-workflows.md#厂商-api-与提示词优化)

## 资源账户

「资源账户」用于读取受保护的 HTTP 或 HTTPS 要素。选择 Basic、Bearer 或自定义请求头。Basic 可加密保存密码或从环境变量读取密码，Bearer 和自定义请求头使用环境变量。账户与要素 URL 的协议、主机和端口须一致。账户「说明」作为 `accountUsage` 随绑定资料提供给 Agent。

URL 要素开启「任务开始时读取内容」后，可读取 `text/*`、XHTML 和 JSON 响应。单个响应上限为 1 MB（1,000,000 字节），超时 15 秒，重定向会终止读取。HTML 会提取静态正文，长内容在任务开始时提供节选，并可通过资料索引按页读取。超限或没有静态正文时会保留原链接并说明原因。抓取到的已配置凭据会替换成 `[REDACTED]`，声明为资源凭据的环境变量会从 Agent 和测试子进程的环境中剔除。[资源读取实现](../server/resources/index.ts)

## 数据与偏好

| 文件 | 默认位置与用途 |
| --- | --- |
| `workbench.sqlite` | `.octoday/`，保存配置、任务和事件，使用 SQLite WAL 模式 |
| `workbench.sqlite.key` | `.octoday/`，保存用于 AES-256-GCM 的密钥，首次保存加密凭据时生成 |
| `workbench.sqlite.lock` | `.octoday/`，限制同一数据目录由一个服务进程使用 |
| `.octoday.preferences.json` | 仓库根目录，保存数据目录、默认执行器、默认任务类型、跟随输出、最近任务数量和主题等偏好 |

「设置 → 默认偏好」中的「会话响应等待时间（秒）」默认为 60 秒。它用于本机任务创建、恢复或分支会话，保存后从下一次连接生效。任务详情的「执行过程」记录请求结果、耗时和 ACP 历史回放进度。

切换数据目录前，等任务和写入操作结束。在「设置」选择一个尚无 OctoDay 数据的目录并保存，OctoDay 会复制数据库和密钥并启用新目录，旧目录可作为备份。手动备份时先停止服务，一起保留数据库与已有密钥文件。需要恢复界面偏好时，一并备份偏好文件。

在「设置 → 存储管理」选择「创建备份」，可把运行中的一致性快照写入指定位置下的新目录。备份包含数据库、已有的凭据密钥、偏好和校验清单。保存备份时请保留整个目录，存放位置只应对有权使用这些凭据的人开放。

恢复前使用「准备恢复副本」，选择备份目录和副本的存放位置。OctoDay 校验文件摘要、SQLite 完整性及本机保存的凭据，在新目录准备数据和偏好。可用结果里给出的 `preferences.json` 作为 `OCTODAY_PREFERENCES_FILE`，由你启动并打开副本。项目的工作区文件、本机引擎原生会话和环境变量在各自位置管理。

## 桌面任务通知

OctoDay 标签页在前台时显示站内提醒。切到其他窗口或关闭所有标签页后，运行在已登录桌面会话中的 OctoDay 服务可发送系统通知。系统通知的显示受桌面通知设置影响。

- Windows 使用系统通知区域，点击通知打开对应任务。
- macOS 使用系统自带的 `osascript`。如果服务的 `PATH` 中有 `terminal-notifier`，系统通知可以直接打开任务。
- Linux 需要服务的 `PATH` 中有 `notify-send`（例如 Debian 和 Ubuntu 的 `libnotify-bin`），并能连接桌面通知服务。支持通知操作的 `notify-send` 和桌面可显示「打开任务」，点击时使用 `PATH` 中的 `xdg-open`。
