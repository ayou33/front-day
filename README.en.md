[中文](README.md) | English

# Front Day

Front Day is a local project knowledge base and Agent workbench. After registering a local project, you can run tasks in it using local Agents or provider APIs, monitor progress in real time, and revisit results or follow up on changes in **Task History**.

## Starting the Workbench

Install **Node.js 24+** and **pnpm**, then run the following commands in the root of the Front Day repository:

```sh
pnpm install
pnpm dev
```

Open [http://127.0.0.1:4317](http://127.0.0.1:4317). The server listens on localhost only, and data is stored by default in `.front-day/` inside the repository. For production builds, custom ports, and custom data directories, see [Configuration & Runtime](docs/configuration.en.md).

## Running Your First Task

1. **Register a project**. In **Projects**, click **Register Project**, select the local project directory you want the Agent to work in, and save the project name.
2. **Configure an executor**. Open **Engines & APIs** and choose one of the following:
   - **Local Agent**. Install and sign in to Cursor, Codex, Claude Code, GitHub Copilot, OpenCode, or Antigravity, then click **Check Connection** on the corresponding engine card. [Installation & sign-in notes](docs/configuration.en.md#local-agents)
   - **Provider API**. Click **Configure Provider API**, choose a provider and model, enter your API key, and set the usage to **Execution & Optimization** or **Task Execution Only**. After saving, click **Check API Connection**.
3. **Start a task**. Return to the project page, click **New Task**, and enter the sample goal below. Under **Execution Settings (Optional)**, select the executor you just configured, keep **Run directly with Agent**, and click **Start Task**.

   > Inspect this project in read-only mode. Summarize its purpose, how to start it, and its main code entry points in three bullet points, and list the files used as evidence.

4. **Review results**. Watch live output in **Execution** and respond to any approval prompts or questions. Once finished, review the result in **Task Overview**. You can revisit this run anytime from **Task History**.

## What to Explore Next

- **Reuse project context**. Add long-term background and shared resources on the project page, and put current requirements, designs, and API specs into iterations. Supports text, URLs, local files, and folders.
- **Multi-stage pipelines & follow-ups**. Chain analysis, development, and testing stages using **Pipeline Templates**. When you need to ask follow-up questions or refine the output, click **Continue** on the task detail page.
- **Share with your editor**. In **Projects → Shared Context**, configure MCP for Cursor, Claude Code, or Codex so your editor can read project context per workspace.

> [!NOTE]
> The workbench UI is currently in Chinese. Built-in **Help** in the left sidebar covers detailed workflows and troubleshooting.

| Projects Page | Task Details |
| --- | --- |
| ![Projects Page](docs/preview/projects.png) | ![Task Details](docs/preview/run-pipeline.png) |

## Topic Documentation

- Startup modes, environment variables, executor setup, resource accounts, and data migration: [Configuration & Runtime](docs/configuration.en.md)
- Prompt assembly, pipelines, follow-ups, and MCP workspace sharing: [Tasks & Context](docs/task-workflows.en.md)
- Code entry points, verification commands, HTTP routes, and SSE events: [Development & HTTP API](docs/development.en.md)
