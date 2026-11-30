[中文](task-workflows.md) | English

# Tasks & Context

For steps to run your first task, see [Quick Start](../README.en.md). For UI workflows such as scheduling, archiving, and restoration, see **Help** in the left sidebar of the workbench.

## From Project Context to Task Prompts

Projects store long-term background, shared resources, and test commands. Iterations store current-scope notes and resources; creating a task from an iteration page includes both layers of context. Resources support text, URLs, local files, and folders—paths inside the project are stored as relative paths, while external resources use local absolute paths. You can also add parsing notes for each resource.

When creating a task, the task type can be left blank so the Agent infers it from the goal. Clicking **Save** lets you preview and edit per-stage prompts in **Task Context**. Unstarted tasks display context differences and, when started, use the latest project, iteration, and resource definitions while preserving the initially saved context and manually edited prompts. Once started, you can inspect the exact content sent on the same page.

Prompts for new sessions start with a brief goal, followed by project background and resources, iteration notes and resources, and an index of resources available for on-demand reading. Depending on the stage, Front Day also includes handoff summaries, task references, previous stage outputs, resource fetch warnings, and test logs, concluding with the full goal, task type, execution requirements, and acceptance criteria. Local Agents can fetch indexed entries via the local HTTP API, while provider APIs use a dedicated resource tool. `content`, `prompt`, and `accountUsage` represent resource body content, parsing notes, and resource account instructions respectively. [Prompt Assembly](../server/run-prompt.ts)

## Pipelines, Approvals, and Retries

**Pipeline Templates** chain Agent stages and test-command stages in sequence, sharing the task working directory across the entire pipeline. Each Agent stage can specify its executor, run mode, stage prompt, and resources. Test stages evaluate results by command exit code, fall back to the project's test command when left blank, and can optionally have an Agent interpret logs in read-only mode.

| Built-in Template | Stages |
| --- | --- |
| Frontend Delivery | Requirements Analysis → Frontend Development → Test Verification, manual release after analysis |
| Requirements Organization | Requirements Refinement → Development Doc |
| Issue Overview | Read & Extract → Categorize & Prioritize |
| Issue Fix | Locate & Reproduce → Fix & Self-Test |
| Problem Analysis | Collect Clues → Root Cause & Solution |
| Implementation Plan | Scope & Dependencies → Implementation Plan |

Built-in templates are seeded on initial setup, and a one-time migration backfills missing template IDs for legacy data directories. The migration preserves edited templates, and deleting a template after migration stays deleted. [Template Definitions](../server/seed.ts) · [Storage & Migrations](../server/storage.ts)

- Each stage can be configured to auto-advance on success or wait for manual release. Direct tasks and pipeline stages also support goal acceptance checks using file changes or command exit codes, with acceptance results displayed separately.
- Approval modes include **Confirm Manually**, **Auto-Allow This Operation**, and **Auto-Deny**. Auto modes only apply to tool permission requests; questions, plan confirmations, and stage releases still require user action.
- Tasks in the same directory or parent/child directories are queued serially, while tasks in unrelated directories can run in parallel. Stopping a task terminates the active Agent and test command. After a server restart, unfinished tasks are marked **Interrupted** with their history preserved.
- Retrying re-runs the current stage. **Use latest project, iteration, and resources** is checked by default; uncheck it to reuse the previous snapshot.

## Provider APIs and Prompt Optimization

- For provider API tasks, you can inspect the context delivery scope in **New Task** and **Task Context**. **Allow Provider API to access project workspace** on a project controls workspace tools, and individual resources can be set to auto-handle, on-demand read only, or exclude. Manually written goals and prompt bodies are sent verbatim. [Context Scope Rules](../shared/task-context.ts)
- Built-in API tools support chunked file reading, reading linked resources, and requesting line-patch approvals. Approval cards show file diffs and byte counts; if a file changes while waiting, it must be re-read and approval requested again. Task details display provider-reported tokens, duration, and budget. [API Session Implementation](../server/model-api-session.ts)
- Once enabled in **Settings → Prompt Optimization**, you can optimize the goal and type when creating a task, or optimize a stage's prompt body before a task starts. Each prompt body supports up to 12,000 characters, and suggestions are applied after confirmation. Optimizing a stage prompt may send any project context included in it. Optimization via a local engine runs a read-only session in a temporary directory and auto-denies tool permission requests.

## Follow-Ups and Handoff

**Continue** on the task detail page offers **Continue current session** and **Start new session with handoff summary**. When the original session can be resumed, continuing sends the new goal and context differences. Using a handoff summary starts a new session linked to the source turn; provider APIs also follow up via handoff summaries. Follow-ups use the latest project and iteration context and are grouped by follow-up chain in **Task History**.

In **Task Overview**, you can review goals, results, and existing branches across turns. Completed local Codex sessions can be opened in the desktop client. For other engines, you can copy the task goal and context to continue in the corresponding client.

## Cross-GUI Workspace Sharing

External clients can use MCP to read Front Day project background, resources, and related tasks per workspace while the Front Day server is running. Sharing settings live under **Projects → Shared Context**, where each workspace can follow the active iteration, pin a specific iteration, or share project context only.

- Cursor and Claude Code support automatic setup by default. Front Day merges project-level MCP configuration and session hooks into registered directories and detected Git worktrees while preserving existing entries. Open the workspace in your client and confirm the connection prompt.
- For Codex and other clients, click **Generate MCP Config** in **Shared Context** to set up manually. Configuration examples and verification steps for Codex are available in the in-app **Help → Shared Context**.
- File resources are referenced by path, online resources with bound accounts retain their URLs in the shared resource index, and sensitive resources expose only an index entry. You can disable automatic setup or revoke generated manual connections on the sharing page. [MCP Tool Implementation](../server/workspace-mcp.ts) · [Auto-Setup Implementation](../server/workspace-mcp-setup.ts)
