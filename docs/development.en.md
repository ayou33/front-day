[中文](development.md) | English

# Development & HTTP API

For installation and startup steps, see [Quick Start](../README.en.md). For environment variables and data paths, see [Configuration & Runtime](configuration.en.md).

## Code Entry Points

| Directory | Contents |
| --- | --- |
| `src/` | React, TypeScript, and Vite single-page app using URL hash routing |
| `server/` | Node.js HTTP server providing pages, JSON APIs, SSE, and MCP, plus execution orchestration and SQLite persistence |
| `shared/` | Types, Zod schemas, and business rules shared between frontend and backend |
| `tests/` | Pure-logic tests, API & workflow integration tests, and browser end-to-end tests |

For locating code by feature, key business rules, and help documentation update requirements, see [Project Guidelines](../AGENTS.md) (in Chinese).

## Development & Verification

In development mode, Vite provides frontend HMR. After TypeScript files in `server/` or `shared/` change, the dev server waits for active and queued tasks and pending writes to finish before automatically restarting and reloading the browser page.

| Command | Purpose |
| --- | --- |
| `pnpm build` | TypeScript type checking and Vite build |
| `node --test tests/run-summary.test.ts tests/run-text.test.ts tests/plan-summary.test.ts` | Example pure-logic tests |
| `pnpm test` | API and workflow regression suite using mock CLIs to cover handshakes, auth, session config, and interactions |
| `pnpm test:browser` | End-to-end UI verification using Playwright and a local browser |

Server startup/restart and the two integration test commands are intended to be run by the user, since the test helpers spawn temporary OctoDay servers. CI runs build and backend regression tests on Windows, macOS, and Ubuntu. [Test Helpers](../tests/support.ts) · [CI Workflow](../.github/workflows/engine-matrix.yml)

## HTTP API

The UI calls the local server via same-origin `/api`. Common routes are listed below; for complete handlers and request validation, see [Server Routes](../server/http/api.ts) and [Shared Validation Schemas](../shared/schemas.ts).

| Method & Path | Purpose |
| --- | --- |
| `GET /api/ping`, `GET /api/catalog` | Check server health, or fetch projects, iterations, resources, executors, and templates |
| `GET /api/directories?path=&files=1` | Browse directories, optionally including files |
| `POST /api/config/:kind`, `PUT/DELETE /api/config/:kind/:id` | Create, update, or delete projects, iterations, resources, accounts, engines, templates, etc. |
| `PATCH /api/config/projects/:id`, `PATCH /api/config/iterations/:id` | Update project or iteration status such as archiving |
| `DELETE /api/config/projects/:id` | Permanently delete an archived project and its associated data. The JSON body confirms the exact `name` and current `archivedAt` |
| `GET /api/config/plan-items`, `GET /api/config/plan-day-marks` | Read plan items and day marks |
| `GET/PUT /api/workspaces/:id`, `POST/DELETE /api/workspaces/:id/connection` | Read or save sharing settings, and generate or revoke manual MCP connections |
| `GET /api/engines/:id/health?projectId=…` | Check local engine connection (`projectId` optional) |
| `GET/POST /api/model-apis`, `PUT/DELETE /api/model-apis/:id` | Manage provider API profiles |
| `POST /api/model-apis/:id/health` | Check provider API key and model |
| `GET/PUT /api/preferences`, `GET/PUT/POST /api/prompt-optimizer` | Read or update preferences, manage prompt optimization, and generate optimized drafts |
| `GET /api/experiences`, `GET /api/experiences/pending-count` | Read the experience library, or the pending-experience count used by the sidebar badge |
| `GET/POST /api/runs`, `GET/PUT /api/runs/:id` | List, create, or save runs; archived runs return summary fields needed for restoration |
| `GET /api/runs/page`, `GET /api/runs/:id/related` | Paginate task history and fetch the current follow-up chain |
| `GET /api/runs/recent-groups?projectId=…&iterationId=…&limit=…` | List recent task groups for a project or iteration. Each group includes the source, the latest matching task, and the fork count. The iteration is optional and the default limit is five groups |
| `GET /api/runs/recent-groups?scope=overview&limit=3` | Fetch recent tasks for all unarchived projects in one request, grouped by project ID. Entries contain the title and latest run ID. The default is three per project, with a maximum of five |
| `GET /api/plans/calendar?startDate=…&endDate=…` | Read manual plans, scheduled iterations, project tasks, date marks, and the relevant same-day ordering in one response |
| `GET /api/plans/task-candidates?projectId=…` | Page through unscheduled project-level task roots. Supports `query` and `cursor` |
| `POST /api/plans/tasks/:id`, `POST /api/plans/iterations/:id` | Set the initial schedule in place using a project ID, start and end dates, status, and optional notes. Returns 409 when a schedule already exists |
| `POST /api/plans/order` | Save the order of mixed calendar entries sharing a start date with `{ date, ids }`. Entries outside the submitted list keep their positions |
| `POST /api/config/plan-items/reorder` | Backward-compatible manual sorting. Send all manual plan IDs for the date and receive the updated manual plans. Returns 409 if that set has changed |
| `GET /api/runs/:id/context-difference` | Inspect context differences for an unstarted run |
| `GET /api/runs/:id/context/:entryId?stage=N` | Fetch full context entry content on demand (`stage` is 0-indexed) |
| `GET/PUT /api/runs/:id/prompt?stage=N` | Preview, save, or reset auto-generated stage prompts |
| `POST /api/runs/:id/optimize-prompt?stage=N` | Generate optimization suggestions for the current prompt body |
| `POST /api/runs/:id/{start,advance,stop,retry,archive,unarchive,approval,followup}` | Start, advance, stop, retry, archive, unarchive, switch approval mode, or send follow-ups |
| `POST /api/runs/:id/interactions/:requestId` | Respond to approvals, questions, or form requests |
| `GET /api/runs/:id/events` | Subscribe to the run's SSE event stream |

### SSE & Request Limits

SSE uses each event's `seq` as its event ID. When reconnecting with a `Last-Event-ID` header or `after` query parameter, the server replays saved events after that sequence number. If the pending send buffer exceeds 4 MiB, the server closes the connection.

The server validates `Host`, `Origin`, and `Sec-Fetch-Site`. Standard JSON request bodies are capped at 2 MB, with an additional inline image quota for creating and editing runs. Production build mode enables CSP and related security headers restricting resource origins and framing. [Server Implementation](../server/index.ts) · [Image Quota](../shared/goal-images.ts)
