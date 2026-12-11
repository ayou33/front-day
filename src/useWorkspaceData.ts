import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Catalog, WorkspaceStatus } from '../shared/contracts.ts'
import { localPlanDate } from '../shared/plans.ts'
import { defaultPreferences } from '../shared/preferences.ts'
import type { Preferences } from '../shared/preferences.ts'
import { read } from './api.ts'
import { message } from './components/ui.tsx'
import { planBriefing } from './plans/plan-summary.ts'
import { pollVisible } from './poll-visible.ts'
import { applyTheme, watchSystemTheme } from './preferences/theme.ts'

const emptyCatalog: Catalog = { projects: [], iterations: [], resources: [], accounts: [], engines: [], templates: [] }
const emptyTasks = [] as NonNullable<WorkspaceStatus['plans']['data']>['tasks']

export function useWorkspaceData() {
  const [catalog, setCatalog] = useState(emptyCatalog)
  const [preferences, setPreferences] = useState<Preferences>(defaultPreferences)
  const [planStatus, setPlanStatus] = useState<{ directory: string; plans?: WorkspaceStatus['plans']['data']; error?: string }>()
  const [running, setRunning] = useState(false)
  const [pendingExperiences, setPendingExperiences] = useState(0)
  const [connection, setConnection] = useState<{ status: 'loading' | 'ready' | 'error'; error: string }>({ status: 'loading', error: '' })
  const [catalogError, setCatalogError] = useState<string>()
  const [preferencesError, setPreferencesError] = useState('')
  const [experienceError, setExperienceError] = useState('')
  const [activityError, setActivityError] = useState('')
  const catalogRevision = useRef(0)
  const statusRevision = useRef(0)
  const preferencesRevision = useRef(0)
  const dataDirectory = useRef('')
  const activityRevision = useRef(0)

  const refresh = useCallback(async (signal?: AbortSignal) => {
    const revision = ++catalogRevision.current
    try {
      const value = await read<Catalog>('/catalog', signal)
      if (!signal?.aborted && revision === catalogRevision.current) {
        setCatalog(value)
        setCatalogError('')
      }
    } catch (error) {
      if (!signal?.aborted && revision === catalogRevision.current) setCatalogError(message(error))
      throw error
    }
  }, [])

  const applyPreferences = useCallback((value: Preferences) => {
    const switched = dataDirectory.current && dataDirectory.current !== value.dataDirectory
    dataDirectory.current = value.dataDirectory
    setPreferences(value)
    setPreferencesError('')
    if (switched) {
      setCatalog(emptyCatalog)
      setCatalogError(undefined)
      setRunning(false)
      setPendingExperiences(0)
      void refresh().catch(() => {})
    }
  }, [refresh])

  const refreshStatus = useCallback(async (signal?: AbortSignal) => {
    const revision = ++statusRevision.current
    const activityVersion = activityRevision.current
    const stale = () => signal?.aborted || revision !== statusRevision.current
    let status: WorkspaceStatus
    try {
      status = await read<WorkspaceStatus>('/workspace-status', signal)
    } catch (error) {
      if (stale()) return
      let connectionError = ''
      try { await read('/ping', signal) }
      catch (failure) { connectionError = message(failure) }
      if (stale()) return
      setConnection({ status: connectionError ? 'error' : 'ready', error: connectionError })
      setPlanStatus(current => ({ directory: dataDirectory.current, error: message(error),
        plans: current?.directory === dataDirectory.current ? current.plans : undefined }))
      setExperienceError(message(error))
      setActivityError(message(error))
      return
    }
    if (stale()) return
    setConnection(current => current.status === 'ready' ? current : { status: 'ready', error: '' })
    setPlanStatus(current => ({ directory: status.dataDirectory, error: status.plans.error,
      plans: status.plans.data ?? (current?.directory === status.dataDirectory ? current.plans : undefined) }))
    if (dataDirectory.current && status.dataDirectory !== dataDirectory.current) return
    if (activityVersion === activityRevision.current && status.activity.data !== undefined) setRunning(status.activity.data)
    setActivityError(status.activity.error ?? '')
    if (status.experiences.data !== undefined) setPendingExperiences(status.experiences.data)
    setExperienceError(status.experiences.error ?? '')
  }, [])

  const acceptPreferences = useCallback((value: Preferences) => {
    preferencesRevision.current++
    applyPreferences(value)
    void refreshStatus()
  }, [applyPreferences, refreshStatus])
  const markRunning = useCallback(() => {
    activityRevision.current++
    setRunning(true)
  }, [])

  useEffect(() => pollVisible(refreshStatus), [refreshStatus])

  useEffect(() => pollVisible(async signal => {
    const revision = preferencesRevision.current
    await Promise.allSettled([refresh(signal), read<Preferences>('/preferences', signal).then(value => {
      if (!signal.aborted && revision === preferencesRevision.current) applyPreferences(value)
    }).catch(error => {
      if (!signal.aborted && revision === preferencesRevision.current) setPreferencesError(message(error))
    })])
  }, 0, 30_000), [applyPreferences, refresh])

  useEffect(() => {
    const theme = preferences.theme ?? 'auto'
    applyTheme(theme)
    try { localStorage.setItem('front-day-theme', theme) } catch { /* private mode */ }
    if (theme === 'auto') return watchSystemTheme(() => applyTheme('auto'))
  }, [preferences.theme])

  const today = localPlanDate()
  const currentPlans = (!preferences.dataDirectory || preferences.dataDirectory === planStatus?.directory) ? planStatus : undefined
  const plans = currentPlans?.plans
  const taskPlanBrief = plans?.tasks ?? emptyTasks
  const briefing = useMemo(() => plans && planBriefing(plans.items, today, [], plans.tasks), [plans, today])
  return { catalog, preferences, running, pendingExperiences, service: connection.status, serviceError: connection.error, briefing, taskPlanBrief,
    catalogError, preferencesError, experienceError, activityError, planError: currentPlans?.error,
    refresh, refreshStatus, acceptPreferences, markRunning }
}
