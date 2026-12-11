[中文](configuration.md) | English

# Configuration & Runtime

For installation and running your first task, see [Quick Start](../README.en.md).

## Startup Modes

Run these commands from the root of the OctoDay repository. Both modes require Node.js 24+, pnpm, and installed dependencies (`pnpm install`).

| Purpose | Command |
| --- | --- |
| Development | `pnpm octoday dev` |
| Production build | Run `pnpm build`, then `pnpm octoday start` |

The server listens only on `127.0.0.1`, defaulting to port `4317`. The workbench runs in local single-user mode and should be accessed from the local machine. When using a production build, rebuild and restart the server after code changes.

Run `pnpm octoday --help` to see available commands, or use `octoday` directly if the executable is linked into your PATH. The existing `pnpm dev`, `pnpm start`, and `pnpm storage:compact` scripts still work.

### Environment Variables

Set these in the terminal where you launch OctoDay.

| Variable | Default | Purpose |
| --- | --- | --- |
| `OCTODAY_PORT` | `4317` | Local HTTP port |
| `OCTODAY_DATA_DIR` | `.octoday/` in repo | Default data directory. If a data directory is already saved in the preferences file, that saved value takes precedence |
| `OCTODAY_PREFERENCES_FILE` | `.octoday.preferences.json` in repo | Local preferences file path |
| `OCTODAY_BROWSER` | Searches common install paths | Chrome, Chromium, or Edge executable used for browser tests |

In-place upgrades continue using an existing `.front-day/` database and encryption key, and the `.front-day.preferences.json` settings file. If both old and new default paths exist, the new paths take precedence. A saved `dataDirectory` still takes precedence over the default data directory. Existing `FRONT_DAY_*` environment variables are accepted as fallbacks for `OCTODAY_*`. Previously configured MCP connections and browser preferences continue to work.

## Local Agents

Manage local CLIs in **Engines & APIs**. OctoDay discovers CLIs from `PATH` and common installation directories, or you can enter an absolute executable path. Sign in to the CLI using the same OS user account that runs the workbench, then click **Check Connection**. To inspect model and mode configuration within a project, select a registered project in **Connection Check Directory**.

| Engine | Entry Point Used by OctoDay | Sign-in Command |
| --- | --- | --- |
| Cursor | `agent acp` | `agent login` |
| Codex | `codex app-server --listen stdio://` | `codex login` |
| Claude Code | Claude Agent ACP adapter `claude-agent-acp` | `claude auth login` |
| GitHub Copilot | ACP-capable CLI via `copilot --acp --stdio` | `copilot login` |
| OpenCode | `opencode acp` | `opencode auth login`, and configure available models in OpenCode |
| Antigravity | Install [Antigravity CLI](https://antigravity.google/docs/cli/acp/) 1.5.0 or later separately, then use `agy acp` | `agy acp --login` |

Entry points, installation guides, and status check commands are defined by the engine configuration. Codex uses the native App Server, while the other engines connect via the ACP SDK. [Engine Guide Configuration](../shared/engines.ts) · [Connection Implementation](../server/executors/local/connections.ts)

- If you are signed in via terminal but the health check fails, verify the OS user account, CLI path, and terminal launch environment. Codex uses `CODEX_HOME` from the launch environment; on Windows, when unset, it attempts to use `~/.codex` for the current user if present.
- Leaving the model blank uses the CLI's default selection. Cursor also supports `Auto` and custom model IDs. Connection checks verify session startup and configuration handling; you can verify actual generation with a small task.
- Automatic selection prefers connected and authenticated engines first, and falls back to engines with an established session whose authentication is pending confirmation. Specify an executor on a task or in **Settings** to pin your choice.

## Provider APIs

In **Engines & APIs → Configure Provider API**, choose a provider, model, and usage, enter your API key, and save. You can pick a preset model or enter a custom model ID, and save multiple named profiles under the same provider. **Check API Connection** sends a short test message to verify authentication, model availability, quota, and network connectivity, which may incur minor usage. [Provider & Model Presets](../shared/prompt-optimizer.ts)

To use a profile for tasks or pipelines, choose a usage that includes task execution. Once prompt optimization is enabled, you can select profiles that support optimization. Deleting an API profile currently used for optimization automatically disables optimization. [Context Delivery & Prompt Optimization](task-workflows.en.md#provider-apis-and-prompt-optimization)

## Resource Accounts

**Resource Accounts** are used to read protected HTTP or HTTPS resources. Choose Basic, Bearer, or Custom Header authentication. Basic can store an encrypted password or read it from an environment variable; Bearer and Custom Header read from environment variables. The account's protocol, host, and port must match the resource URL. The account **Description** is passed to the Agent as `accountUsage` alongside the bound resource.

When **Read content at task start** is enabled on a URL resource, OctoDay can fetch `text/*`, XHTML, and JSON responses. Each response is capped at 1 MB (1,000,000 bytes) with a 15-second timeout. Redirects abort the fetch. OctoDay extracts static text from HTML and provides excerpts and paginated access for long resources. If the response exceeds the cap or has no static text, OctoDay gives the reason and retains the original link. Configured credentials in fetched content are replaced with `[REDACTED]`, and environment variables declared as resource credentials are stripped from Agent and test child processes. [Resource Fetch Implementation](../server/resources/index.ts)

## Data & Preferences

| File | Default Location & Purpose |
| --- | --- |
| `workbench.sqlite` | `.octoday/`, stores configuration, tasks, and events using SQLite WAL mode |
| `workbench.sqlite.key` | `.octoday/`, stores the AES-256-GCM encryption key, generated when saving encrypted credentials for the first time |
| `workbench.sqlite.lock` | `.octoday/`, ensures only one server process uses a given data directory |
| `.octoday.preferences.json` | Repo root, stores preferences such as data directory, default executor, default task type, follow output, recent task limit, and theme |

The session response timeout in Settings defaults to 60 seconds. It applies when a task on a local engine opens, restores, or forks a session. Changes apply on the next connection. The run timeline shows the request outcome, elapsed time, and ACP history replay progress.

Before switching data directories, wait for running tasks and write operations to complete. Select an empty directory without existing OctoDay data in **Settings** and save; OctoDay copies the database and key to the new directory and activates it, leaving the old directory as a backup. For manual backups, stop the server first and back up both the database and any existing key file together. Include the preferences file if you also want to restore UI preferences.

## Desktop task notifications

OctoDay shows an in-app alert when one of its tabs is in the foreground. When you switch windows or close all tabs, the server can send desktop notifications while it is running in your signed-in desktop session. The operating system's notification settings control whether those alerts appear.

- Windows uses the system notification area. Click the notification to open its task.
- macOS uses the built-in `osascript` command. If `terminal-notifier` is on the server's `PATH`, clicking the notification opens its task.
- Linux needs `notify-send` on the server's `PATH` (for example, `libnotify-bin` on Debian or Ubuntu) and access to a desktop notification service. With action support in both `notify-send` and the desktop, **Open task** uses `xdg-open` from the server's `PATH`.
