[中文](README.md) | English

<p><img src="public/octoday-logo.svg" alt="OctoDay" width="240"></p>

**星期八**

OctoDay is a local AI workbench for organizing project context, planning iterations, assigning tasks to local agents or provider APIs, and reviewing deliverables. Use **Task History** to review results, follow up, and capture reusable lessons.

## Starting the Workbench

Install **Node.js 24+** and **pnpm**, then clone and start OctoDay. If you already have a checkout, install dependencies and start it from that directory.

```sh
git clone https://github.com/ayou33/octoday.git
cd octoday
pnpm install
pnpm octoday dev
```

Open [http://127.0.0.1:4317](http://127.0.0.1:4317). The server listens on localhost only. New installations store data in `.octoday/` inside the repository. Upgrades continue using existing data and preferences. For production builds, custom ports, and custom data directories, see [Configuration & Runtime](docs/configuration.en.md).

## Running Your First Task

1. **Register a project**. In **Projects & Iterations**, click **Register Project**, select the local project directory you want the agent to work in, and save the project name.
2. **Configure an executor**. Open **Engines & APIs** and choose one of the following:
   - **Local Agent**. Install and sign in to Cursor, Codex, Claude Code, GitHub Copilot, OpenCode, or Antigravity, then click **Check Connection** on the corresponding engine card. [Installation & sign-in notes](docs/configuration.en.md#local-agents)
   - **Provider API**. Click **Configure Provider API**, choose a provider and model, enter your API key, and set the usage to **Execution & Optimization** or **Task Execution Only**. After saving, click **Check API Connection**.
3. **Start a task**. Return to the project page, click **New Task**, and enter the sample goal below. Under **Execution Settings (Optional)**, select the executor you just configured, keep **Run directly with Agent**, and click **Start Task**.

   > Review the project materials in read-only mode. List the goals, key constraints, and open questions. Cite the files that support your findings.

4. **Review results**. Watch live output in **Execution** and respond to any approval prompts or questions. Once finished, review the result in **Task Overview**. You can revisit this run anytime from **Task History**.

## What to Explore Next

- **Reuse project context**. Add long-term background and shared resources on the project page, and put current requirements, designs, and API specs into iterations. Supports text, URLs, local files, and folders.
- **Multi-stage pipelines & follow-ups**. Chain analysis, production, and review stages using **Pipeline Templates**. When you need to ask follow-up questions or refine the output, click **Continue** on the task detail page.
- **Share with your editor**. In **Projects → Shared Context**, configure MCP for Cursor, Claude Code, or Codex so your editor can read project context per workspace.

> [!NOTE]
> The workbench UI is currently in Chinese. Built-in **Help** in the left sidebar covers detailed workflows and troubleshooting.

## Topic Documentation

- Startup modes, environment variables, executor setup, resource accounts, and data migration: [Configuration & Runtime](docs/configuration.en.md)
- Prompt assembly, pipelines, follow-ups, and MCP workspace sharing: [Tasks & Context](docs/task-workflows.en.md)
- Code entry points, verification commands, HTTP routes, and SSE events: [Development & HTTP API](docs/development.en.md)
