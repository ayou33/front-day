import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Catalog, PlanItem } from '../shared/contracts.ts'
import { localPlanDate } from '../shared/plans.ts'
import type { PlanSchedule } from '../shared/plans.ts'
import { defaultPreferences } from '../shared/preferences.ts'
import type { Preferences } from '../shared/preferences.ts'
import type { ExperiencePendingCount } from '../shared/project-experiences.ts'
import { read } from './api.ts'
import { message } from './components/ui.tsx'
import { planBriefing } from './plans/plan-summary.ts'
import { pollVisible } from './poll-visible.ts'
import { applyTheme, watchSystemTheme } from './preferences/theme.ts'

const emptyCatalog: Catalog = { projects: [], iterations: [], resources: [], accounts: [], engines: [], templates: [] }

export function useWorkspaceData() {
  const [catalog, setCatalog] = useState(emptyCatalog)
  const [preferences, setPreferences] = useState<Preferences>(defaultPreferences)
  const [plans, setPlans] = useState<PlanItem[]>([])
  const [taskPlanBrief, setTaskPlanBrief] = useState<Pick<PlanSchedule, 'endDate' | 'status'>[]>([])
  const [running, setRunning] = useState(false)
  const [pendingExperiences, setPendingExperiences] = useState(0)
  const [connection, setConnection] = useState<{ status: 'loading' | 'ready' | 'error'; error: string }>({ status: 'loading', error: '' })
  const catalogRevision = useRef(0)
  const plansRevision = useRef(0)
  const preferencesRevision = useRef(0)
  const activityRevision = useRef(0)

  const refresh = useCallback(async (signal?: AbortSignal) => {
    const revision = ++catalogRevision.current
    const value = await read<Catalog>('/catalog', signal)
    if (!signal?.aborted && revision === catalogRevision.current) setCatalog(value)
  }, [])
  const refreshPlans = useCallback(async (signal?: AbortSignal) => {
    const revision = ++plansRevision.current
    const [value, tasks] = await Promise.all([
      read<PlanItem[]>('/config/plan-items', signal),
      read<Pick<PlanSchedule, 'endDate' | 'status'>[]>('/plans/task-brief', signal).catch(() => undefined),
    ])
    if (!signal?.aborted && revision === plansRevision.current) {
      setPlans(value)
      if (Array.isArray(tasks)) setTaskPlanBrief(tasks)
    }
  }, [])
  const acceptPreferences = useCallback((value: Preferences) => {
    preferencesRevision.current++
    setPreferences(value)
    void refresh().catch(() => {})
    void refreshPlans().catch(() => {})
  }, [refresh, refreshPlans])
  const markRunning = useCallback(() => {
    activityRevision.current++
    setRunning(true)
  }, [])

  useEffect(() => pollVisible(async signal => {
    const preferencesVersion = preferencesRevision.current
    const activityVersion = activityRevision.current
    const results = await Promise.allSettled([
      refresh(signal),
      refreshPlans(signal),
      read<{ active: boolean }>('/runs/activity', signal).then(value => {
        if (!signal.aborted && activityVersion === activityRevision.current) setRunning(value.active)
      }),
      read<ExperiencePendingCount>('/experiences/pending-count', signal).then(value => {
        if (!signal.aborted) setPendingExperiences(value.pending)
      }),
      read<Preferences>('/preferences', signal).then(value => {
        if (!signal.aborted && preferencesVersion === preferencesRevision.current) setPreferences(value)
      }),
    ])
    if (signal.aborted) return
    const failure = results.find(result => result.status === 'rejected')
    const status = failure ? 'error' : 'ready'
    const error = failure ? message(failure.reason) : ''
    setConnection(current => current.status === status && current.error === error ? current : { status, error })
  }), [refresh, refreshPlans])

  useEffect(() => {
    const theme = preferences.theme ?? 'auto'
    applyTheme(theme)
    try { localStorage.setItem('front-day-theme', theme) } catch { /* private mode */ }
    if (theme === 'auto') return watchSystemTheme(() => applyTheme('auto'))
  }, [preferences.theme])

  const today = localPlanDate()
  const briefing = useMemo(() => {
    const openProjects = new Set(catalog.projects.filter(project => !project.archivedAt).map(project => project.id))
    return planBriefing(plans, today, catalog.iterations.filter(iteration => openProjects.has(iteration.projectId)), taskPlanBrief)
  }, [plans, today, catalog, taskPlanBrief])
  return { catalog, preferences, running, pendingExperiences, service: connection.status, serviceError: connection.error, briefing,
    refresh, refreshPlans, acceptPreferences, markRunning }
}
