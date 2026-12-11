import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, resolve } from 'node:path'
import { z } from 'zod'
import { taskTypes } from '../shared/context.ts'
import type { TaskType } from '../shared/context.ts'
import { defaultPreferences, sessionWaitLimits, themes } from '../shared/preferences.ts'
import type { Preferences } from '../shared/preferences.ts'

export function workbenchPaths(root: string, env = process.env) {
  const currentData = resolve(root, '.octoday')
  const legacyData = resolve(root, '.front-day')
  const currentPreferences = resolve(root, '.octoday.preferences.json')
  const legacyPreferences = resolve(root, '.front-day.preferences.json')
  const existing = (path: string) => statSync(path, { throwIfNoEntry: false }) !== undefined
  const defaultDataDirectory = resolve(env.OCTODAY_DATA_DIR || env.FRONT_DAY_DATA_DIR ||
    (!existing(resolve(currentData, 'workbench.sqlite')) && existing(resolve(legacyData, 'workbench.sqlite')) ? legacyData : currentData))
  return {
    // Keep existing databases and their encryption keys in place. A saved dataDirectory still takes precedence.
    defaultDataDirectory,
    preferencesFile: resolve(env.OCTODAY_PREFERENCES_FILE || env.FRONT_DAY_PREFERENCES_FILE ||
      (!existing(currentPreferences) && (existing(legacyPreferences) || defaultDataDirectory === legacyData)
        ? legacyPreferences : currentPreferences)),
  }
}

export const preferencesSchema = z.object({
  dataDirectory: z.string().trim().max(1000).refine(path => isAbsolute(path) && !path.includes('\0'), '请选择本机数据目录'),
  defaultEngineId: z.string().max(100),
  defaultTaskType: z.enum(['', ...Object.keys(taskTypes) as TaskType[]]),
  followOutput: z.boolean(),
  recentTaskLimit: z.number().int().min(1).max(30),
  sessionWaitSeconds: z.number().int().min(sessionWaitLimits.min).max(sessionWaitLimits.max).default(defaultPreferences.sessionWaitSeconds),
  theme: z.enum(themes).default('auto'),
})

export function loadPreferences(filename: string, dataDirectory: string): Preferences {
  const defaults = { ...defaultPreferences, dataDirectory }
  try {
    const saved = JSON.parse(readFileSync(filename, 'utf8'))
    return preferencesSchema.parse({ ...defaults, ...saved })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return defaults
    throw error
  }
}

export function savePreferences(filename: string, preferences: Preferences) {
  mkdirSync(dirname(filename), { recursive: true })
  const temporary = `${filename}.${randomUUID()}.tmp`
  try {
    writeFileSync(temporary, JSON.stringify(preferences, null, 2), { flag: 'wx', mode: 0o600 })
    renameSync(temporary, filename)
  } finally { rmSync(temporary, { force: true }) }
}
