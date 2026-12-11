import type { DatabaseSync } from 'node:sqlite'
import type { ExperienceSettings, ProjectExperience } from '../../shared/project-experiences.ts'
import { parse } from './parse.ts'

const members = 'IN (SELECT value FROM json_each(?))'

export function deleteRunData(db: DatabaseSync, ids: string[]) {
  const runIds = JSON.stringify(ids)
  // Older databases have restrictive foreign keys on these tables.
  for (const table of ['project_experience_feedback', 'goal_images', 'run_file_previews', 'run_events',
    'run_native_event_blocks', 'run_display_event_blocks', 'run_display_event_sizes', 'task_notices']) {
    db.prepare(`DELETE FROM ${table} WHERE run_id ${members}`).run(runIds)
  }
  db.prepare(`DELETE FROM run_summaries WHERE id ${members}`).run(runIds)
  db.prepare(`DELETE FROM runs WHERE id ${members}`).run(runIds)
}

export function removeRunExperienceSources(db: DatabaseSync, ids: string[], removeOrphanExperiences = false) {
  const runIds = JSON.stringify(ids)
  const references = db.prepare(`SELECT experience.id, experience.json FROM project_experiences AS experience
    WHERE EXISTS (SELECT 1 FROM json_each(experience.json, '$.sources') AS source
      WHERE json_extract(source.value, '$.runId') ${members})`).all(runIds)
  const removed = new Set(ids)
  for (const row of references) {
    const experience = parse<ProjectExperience>(row)
    const sources = experience.sources.filter(source => !removed.has(source.runId))
    if (sources.length || !removeOrphanExperiences) {
      db.prepare('UPDATE project_experiences SET json = ? WHERE id = ?').run(JSON.stringify({ ...experience, sources }), row.id)
    } else db.prepare('DELETE FROM project_experiences WHERE id = ?').run(row.id)
  }
}

export function removePlanOrderItems(db: DatabaseSync, planIds: Set<string>) {
  const planOrders = db.prepare("SELECT key, value AS json FROM settings WHERE key LIKE 'calendar-plan-order:%'").all()
  for (const row of planOrders) {
    const order = parse<string[]>(row)
    const remaining = order.filter(id => !planIds.has(id))
    if (remaining.length === order.length) continue
    if (remaining.length >= 2) db.prepare('UPDATE settings SET value = ? WHERE key = ?').run(JSON.stringify(remaining), row.key)
    else db.prepare('DELETE FROM settings WHERE key = ?').run(row.key)
  }
}

export function deleteProjectData(db: DatabaseSync, projectId: string) {
  const runs = db.prepare("SELECT id FROM runs WHERE json_extract(json, '$.project.id') = ?").all(projectId)
  const iterations = db.prepare("SELECT id FROM configs WHERE kind = 'iterations' AND json_extract(json, '$.projectId') = ?").all(projectId)
  const ids = runs.map(({ id }) => String(id))
  deleteRunData(db, ids)
  db.prepare('DELETE FROM project_experiences WHERE project_id = ?').run(projectId)
  removeRunExperienceSources(db, ids, true)

  db.prepare("DELETE FROM configs WHERE kind IN ('iterations', 'resources') AND json_extract(json, '$.projectId') = ?").run(projectId)
  db.prepare('DELETE FROM settings WHERE key = ? OR instr(key, ?) = 1 OR instr(key, ?) = 1')
    .run(`workspace-sharing:${projectId}`, `prompt-template:${projectId}:`, `experience-cursor:${projectId}:`)

  const scan = db.prepare("SELECT value AS json FROM settings WHERE key = 'experience-learning'").get()
  if (scan) {
    const settings = parse<ExperienceSettings>(scan)
    const projects = settings.projects.filter(item => item.projectId !== projectId)
    if (projects.length !== settings.projects.length) {
      db.prepare("UPDATE settings SET value = ? WHERE key = 'experience-learning'")
        .run(JSON.stringify({ ...settings, enabled: settings.enabled && projects.length > 0, projects }))
    }
  }

  removePlanOrderItems(db, new Set([...runs.map(({ id }) => `task:${id}`), ...iterations.map(({ id }) => `iteration:${id}`)]))
}
