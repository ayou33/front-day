import { engineGuides } from '../../shared/engines.ts'
import type { Provider } from '../../shared/engines.ts'
import { legacyIterationElements } from '../../shared/context.ts'
import { terminalStatuses } from '../../shared/contracts.ts'
import type { Iteration, IterationSnapshot, Run, RunEvent } from '../../shared/contracts.ts'
import { isCursorExecutionError } from '../executors/local/output.ts'
import { builtinTemplates, frontendDelivery, isLegacyBuiltinTemplate } from '../seed.ts'
import type { Store } from './index.ts'
import { packRunEvents } from './event-blocks.ts'
import { parse } from './parse.ts'

export const conversationEventFilter = `json_extract(json, '$.kind') = 'turn'
  OR (json_extract(json, '$.kind') = 'native' AND json_extract(json, '$.name') = 'turn/completed')`

export function initializeStorage(store: Store) {
  store.db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS configs (kind TEXT NOT NULL, id TEXT NOT NULL, json TEXT NOT NULL, PRIMARY KEY (kind, id));
    CREATE UNIQUE INDEX IF NOT EXISTS active_iteration_per_project ON configs(json_extract(json, '$.projectId'))
      WHERE kind = 'iterations' AND json_extract(json, '$.active') = 1 AND json_extract(json, '$.archivedAt') IS NULL;
    CREATE TABLE IF NOT EXISTS account_secrets (account_id TEXT PRIMARY KEY, sealed TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS runs (id TEXT PRIMARY KEY, created_at TEXT NOT NULL, json TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS runs_by_directory ON runs(json_extract(json, '$.project.directory'));
    CREATE INDEX IF NOT EXISTS runs_by_due_date ON runs(json_extract(json, '$.dueDate')) WHERE json_extract(json, '$.dueDate') IS NOT NULL;
    CREATE TABLE IF NOT EXISTS goal_images (run_id TEXT NOT NULL REFERENCES runs(id), id TEXT NOT NULL, mime TEXT NOT NULL,
      bytes BLOB NOT NULL, PRIMARY KEY (run_id, id));
    CREATE TABLE IF NOT EXISTS run_file_previews (run_id TEXT NOT NULL REFERENCES runs(id), stage INTEGER NOT NULL,
      attempt INTEGER NOT NULL, path TEXT NOT NULL, json TEXT NOT NULL, PRIMARY KEY (run_id, stage, attempt, path));
    CREATE TABLE IF NOT EXISTS run_events (seq INTEGER PRIMARY KEY AUTOINCREMENT, run_id TEXT NOT NULL REFERENCES runs(id), json TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS run_events_order ON run_events(run_id, seq);
    CREATE INDEX IF NOT EXISTS run_conversation_events ON run_events(run_id, seq) WHERE ${conversationEventFilter};
    CREATE INDEX IF NOT EXISTS run_stage_states ON run_events(run_id, json_extract(json, '$.stageIndex'), json_extract(json, '$.attempt'), seq)
      WHERE json_extract(json, '$.kind') = 'state';
    CREATE TABLE IF NOT EXISTS run_native_event_blocks (
      run_id TEXT NOT NULL REFERENCES runs(id), last_seq INTEGER NOT NULL, payload BLOB NOT NULL,
      PRIMARY KEY (run_id, last_seq)
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS run_display_event_blocks (
      run_id TEXT NOT NULL REFERENCES runs(id), last_seq INTEGER NOT NULL, payload BLOB NOT NULL,
      PRIMARY KEY (run_id, last_seq)
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS run_display_event_sizes (
      run_id TEXT NOT NULL REFERENCES runs(id), stage INTEGER NOT NULL, attempt INTEGER NOT NULL, chars INTEGER NOT NULL,
      PRIMARY KEY (run_id, stage, attempt)
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS task_notices (
      id INTEGER PRIMARY KEY AUTOINCREMENT, run_id TEXT NOT NULL REFERENCES runs(id),
      notice_key TEXT NOT NULL, actionable INTEGER NOT NULL, json TEXT NOT NULL, UNIQUE(run_id, notice_key)
    );
    CREATE INDEX IF NOT EXISTS task_notice_actionable ON task_notices(actionable, id);
    CREATE TABLE IF NOT EXISTS run_summaries (
      id TEXT PRIMARY KEY REFERENCES runs(id), root_id TEXT NOT NULL, project_id TEXT NOT NULL, project_name TEXT NOT NULL,
      iteration_id TEXT NOT NULL, iteration_name TEXT NOT NULL, archived INTEGER NOT NULL, status TEXT NOT NULL,
      updated_at TEXT NOT NULL, created_at TEXT NOT NULL, search TEXT NOT NULL, json TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS summary_by_archive ON run_summaries(archived, updated_at DESC, id DESC);
    CREATE INDEX IF NOT EXISTS summary_by_project ON run_summaries(archived, project_id, updated_at DESC, id DESC);
    CREATE INDEX IF NOT EXISTS summary_by_iteration ON run_summaries(archived, project_id, iteration_id, updated_at DESC, id DESC);
    CREATE INDEX IF NOT EXISTS summary_by_iteration_only ON run_summaries(archived, iteration_id, updated_at DESC, id DESC);
    CREATE INDEX IF NOT EXISTS summary_scopes ON run_summaries(project_id, iteration_id, project_name, iteration_name);
    CREATE INDEX IF NOT EXISTS summary_by_root ON run_summaries(root_id, updated_at DESC, id DESC);
    CREATE INDEX IF NOT EXISTS summary_by_status ON run_summaries(status);
    CREATE INDEX IF NOT EXISTS summary_by_continuation ON run_summaries(json_extract(json, '$.continuation.parentId')) WHERE archived = 0;
    CREATE TABLE IF NOT EXISTS task_attention_item_resolutions (
      run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE, item_id TEXT NOT NULL, revision INTEGER NOT NULL,
      PRIMARY KEY (run_id, item_id)
    );
    CREATE TRIGGER IF NOT EXISTS clear_attention_item_resolutions AFTER UPDATE OF status ON run_summaries
      WHEN OLD.status <> NEW.status BEGIN
        DELETE FROM task_attention_item_resolutions WHERE run_id = NEW.id
          AND (item_id IN (NEW.id || ':failed:', NEW.id || ':recovery:')
            OR (NEW.status = 'queued' AND instr(item_id, NEW.id || ':review:') = 1));
      END;
    CREATE TABLE IF NOT EXISTS project_experiences (
      id TEXT PRIMARY KEY, project_id TEXT NOT NULL, iteration_id TEXT, fingerprint TEXT NOT NULL,
      updated_at TEXT NOT NULL, json TEXT NOT NULL, UNIQUE(project_id, fingerprint)
    );
    CREATE INDEX IF NOT EXISTS experiences_by_project ON project_experiences(project_id, updated_at DESC, id);
    CREATE TABLE IF NOT EXISTS project_experience_feedback (
      experience_id TEXT NOT NULL REFERENCES project_experiences(id) ON DELETE CASCADE,
      run_id TEXT NOT NULL REFERENCES runs(id), revision INTEGER NOT NULL, value TEXT NOT NULL,
      PRIMARY KEY(experience_id, run_id, revision)
    );
  `)
  if (store.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'task_attention_resolutions'").get()) {
    store.transaction(() => store.db.exec(`
      INSERT OR IGNORE INTO task_attention_item_resolutions
        SELECT r.run_id, r.run_id || CASE WHEN s.status = 'failed' THEN ':failed:' ELSE ':recovery:' END, r.revision
        FROM task_attention_resolutions AS r JOIN run_summaries AS s ON s.id = r.run_id
        WHERE s.status IN ('failed', 'interrupted');
      DROP TRIGGER IF EXISTS clear_attention_resolution;
      DROP TABLE task_attention_resolutions;
    `))
  }
  if (!store.db.prepare('SELECT 1 FROM settings WHERE key = ?').get('seed-v1')) {
    store.transaction(() => {
      store.saveConfig('engines', { name: 'Cursor', provider: 'cursor', executable: '', model: '', mode: 'agent' }, 'cursor-default')
      store.saveConfig('engines', { name: 'Codex', provider: 'codex', executable: '', model: '', mode: 'agent' }, 'codex-default')
      const { id, ...template } = frontendDelivery
      store.saveConfig('templates', template, id)
      store.db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run('seed-v1', 'true')
    })
  }
  migrateIterationElements(store)
  migrateIterationActivation(store)
  seedEngines(store, 'additional-engines-v1', ['claude', 'copilot', 'opencode'])
  seedEngines(store, 'antigravity-engine-v1', ['antigravity'])
  seedBuiltinTemplates(store)
  migrateFolderResources(store)
  migrateRunStart(store)
  migrateRunSummaries(store)
  migrateCursorExecutionErrors(store)
  const statuses = JSON.stringify([...terminalStatuses])
  const finished = store.db.prepare('SELECT id FROM run_summaries WHERE status IN (SELECT value FROM json_each(?))').all(statuses)
  for (const { id } of finished) store.transaction(() => packRunEvents(store.db, String(id)))
}

function seedEngines(store: Store, version: string, providers: Provider[]) {
  if (store.db.prepare('SELECT 1 FROM settings WHERE key = ?').get(version)) return
  store.transaction(() => {
    const configured = store.listConfig('engines')
    for (const provider of providers) {
      const id = `${provider}-default`
      if (!configured.some(engine => engine.provider === provider || engine.id === id)) {
        store.saveConfig('engines', { name: engineGuides[provider].name, provider, executable: '', model: '', mode: 'agent' }, id)
      }
    }
    store.db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run(version, 'true')
  })
}

function migrateCursorExecutionErrors(store: Store) {
  const version = 'cursor-execution-errors-v1'
  if (store.db.prepare('SELECT 1 FROM settings WHERE key = ?').get(version)) return
  store.transaction(() => {
    const candidates = store.db.prepare(`SELECT runs.json FROM run_summaries JOIN runs USING (id)
      WHERE run_summaries.status = 'succeeded' AND instr(runs.json, 'Error: RetriableError: [') > 0`).all()
    const lastTurn = store.db.prepare(`SELECT seq, json FROM run_events WHERE run_id = ?
      AND json_extract(json, '$.stageIndex') = ? AND json_extract(json, '$.attempt') = ?
      AND json_extract(json, '$.kind') = 'turn' AND json_extract(json, '$.name') = 'finished'
      ORDER BY seq DESC LIMIT 1`)
    const repairTurn = store.db.prepare(`UPDATE run_events SET json = json_remove(json_set(json, '$.data.status', 'failed'), '$.data.text')
      WHERE seq = ?`)
    for (const candidate of candidates) {
      const run = parse<Run>(candidate)
      const stage = run.stages[run.stageIndex]
      const attempt = run.attempts[run.stageIndex]?.at(-1)
      if (run.status !== 'succeeded' || stage?.kind !== 'agent' || stage.engine?.provider !== 'cursor'
        || attempt?.status !== 'succeeded' || !isCursorExecutionError(attempt.output)) continue
      const error = attempt.output
      const turn = lastTurn.get(run.id, run.stageIndex, attempt.number)
      if (turn) {
        const { data } = parse<RunEvent>(turn)
        const finished = data as { status?: string; text?: string } | undefined
        if (finished?.status !== 'succeeded' || finished.text !== error) continue
        repairTurn.run(Number(turn.seq))
      }
      Object.assign(attempt, { status: 'failed', error, output: undefined, acceptance: undefined })
      Object.assign(run, { status: 'failed', error })
      store.writeRun(run)
      store.insertEvent(run, 'system', '执行说明', { text: error })
    }
    store.db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run(version, 'true')
  })
}

function migrateRunSummaries(store: Store) {
  const version = 'run-summaries-v1'
  if (store.db.prepare('SELECT 1 FROM settings WHERE key = ?').get(version)) return
  store.transaction(() => {
    const runs = store.listRuns().reverse()
    const byId = new Map(runs.map(run => [run.id, run]))
    for (const run of runs) {
      let root = run
      const visited = new Set([run.id])
      while (root.continuation) {
        const parent = byId.get(root.continuation.parentId)
        if (!parent || visited.has(parent.id)) break
        root = parent
        visited.add(root.id)
      }
      store.saveSummary(run, root.id)
    }
    store.db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run(version, 'true')
  })
}

function migrateRunStart(store: Store) {
  const version = 'run-started-v1'
  if (store.db.prepare('SELECT 1 FROM settings WHERE key = ?').get(version)) return
  store.transaction(() => {
    // A stopped task may have left the queue before it recorded an attempt.
    store.db.exec(`
      UPDATE runs SET json = json_set(json, '$.started', json(CASE
        WHEN json_extract(runs.json, '$.status') NOT IN ('saved', 'stopped')
          OR EXISTS (SELECT 1 FROM json_each(runs.json, '$.attempts') WHERE json_array_length(value) > 0)
          OR EXISTS (SELECT 1 FROM run_events WHERE run_id = runs.id
            AND json_extract(run_events.json, '$.kind') = 'state'
            AND json_extract(run_events.json, '$.data.status') = 'queued')
        THEN 'true' ELSE 'false' END))
      WHERE json_type(json, '$.started') IS NULL
    `)
    store.db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run(version, 'true')
  })
}

function migrateFolderResources(store: Store) {
  const version = 'folder-resources-v1'
  if (store.db.prepare('SELECT 1 FROM settings WHERE key = ?').get(version)) return
  store.transaction(() => {
    for (const resource of store.listConfig('resources')) {
      if ((resource as { kind: string }).kind === 'folder') store.saveConfig('resources', { ...resource, kind: 'file' }, resource.id)
    }
    store.db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run(version, 'true')
  })
}

function seedBuiltinTemplates(store: Store) {
  const legacyVersion = 'builtin-templates-v1'
  const version = 'builtin-templates-v2'
  const hasSetting = store.db.prepare('SELECT 1 FROM settings WHERE key = ?')
  if (hasSetting.get(version)) return
  store.transaction(() => {
    const seeded = hasSetting.get(legacyVersion)
    for (const { id, ...template } of [frontendDelivery, ...builtinTemplates]) {
      const current = store.getConfig('templates', id)
      if (current ? isLegacyBuiltinTemplate(current) : !seeded && id !== frontendDelivery.id) {
        store.saveConfig('templates', template, id)
      }
    }
    store.db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)').run(legacyVersion, 'true')
    store.db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run(version, 'true')
  })
}

function migrateIterationElements(store: Store) {
  const version = 'iteration-elements-v1'
  if (store.db.prepare('SELECT 1 FROM settings WHERE key = ?').get(version)) return
  store.transaction(() => {
    const resources = store.listConfig('resources')
    for (const iteration of store.listConfig('iterations') as IterationSnapshot[]) {
      if (iteration.scope === undefined && iteration.context === undefined) continue
      for (const element of legacyIterationElements(iteration)) {
        const exists = resources.some(resource => resource.projectId === iteration.projectId && resource.iterationId === iteration.id && resource.kind === 'text'
          && resource.name === element.name && resource.category === element.category && resource.value === element.value)
        if (!exists) store.saveConfig('resources', { ...element, projectId: iteration.projectId, iterationId: iteration.id,
          kind: 'text', prompt: '', fetch: false, accountId: '' })
      }
      const { id, projectId, name, description, active, archivedAt, agentGuide } = iteration
      store.saveConfig('iterations', { projectId, name, description: description ?? '', active, archivedAt, agentGuide }, id)
    }
    store.db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run(version, 'true')
  })
}

function migrateIterationActivation(store: Store) {
  const version = 'iteration-activation-v1'
  if (store.db.prepare('SELECT 1 FROM settings WHERE key = ?').get(version)) return
  store.transaction(() => {
    const iterations = new Map<string, Iteration[]>()
    for (const iteration of store.listConfig('iterations')) {
      if (iteration.archivedAt) continue
      const project = iterations.get(iteration.projectId)
      if (project) project.push(iteration)
      else iterations.set(iteration.projectId, [iteration])
    }
    for (const [iteration, ...others] of iterations.values()) {
      if (!others.length && iteration.active === undefined) store.saveConfig('iterations', { ...iteration, active: true }, iteration.id)
    }
    store.db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run(version, 'true')
  })
}
