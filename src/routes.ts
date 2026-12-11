import { Activity, BookOpen, Cable, CalendarRange, Folder, GitFork, KeyRound, LifeBuoy, Settings } from 'lucide-react'
import { attentionLabels } from '../shared/task-review.ts'
import type { TaskAttentionKind } from '../shared/task-review.ts'

export const pages = {
  projects: { label: '项目与迭代', icon: Folder },
  runs: { label: '任务记录', icon: Activity },
  experiences: { label: '经验与学习', icon: BookOpen },
  plans: { label: '计划', icon: CalendarRange },
  settings: { label: '引擎与 API', icon: Cable },
  templates: { label: '流水线模板', icon: GitFork },
  accounts: { label: '资源账户', icon: KeyRound },
  preferences: { label: '设置', icon: Settings },
  help: { label: '帮助', icon: LifeBuoy },
}
export type Page = keyof typeof pages
export type TaskHistoryScope = { projectId: string; iterationId?: string; archived?: true }
export type AttentionFilters = { projectId?: string; iterationId?: string; kind?: TaskAttentionKind; resolved?: true; returnScope?: TaskHistoryScope }

export function readRoute(hash: string) {
  const [path, query] = hash.slice(1).split('?')
  const params = new URLSearchParams(query)
  const [page, id, branch, iterationId] = path.split('/').filter(Boolean)
  const validId = /^[a-z0-9-]{1,100}$/i
  const historyProjectId = params.get('projectId') ?? ''
  const historyIterationId = params.get('iterationId') ?? ''
  const inAttention = page === 'runs' && params.get('attention') === '1'
  const scopeProjectId = inAttention ? params.get('historyProjectId') ?? '' : historyProjectId
  const scopeIterationId = inAttention ? params.get('historyIterationId') ?? '' : historyIterationId
  const historyScope = page === 'runs' && validId.test(scopeProjectId) ? {
    projectId: scopeProjectId, iterationId: validId.test(scopeIterationId) ? scopeIterationId : undefined,
    ...(params.get(inAttention ? 'historyArchived' : 'archived') === '1' && { archived: true }),
  } satisfies TaskHistoryScope : undefined
  const attentionKind = params.get('kind')
  const evidenceStage = params.get('stage')
  const evidenceAttempt = params.get('attempt')
  return { page: (page && Object.hasOwn(pages, page) ? page : 'projects') as Page,
    id: ['projects', 'runs', 'templates'].includes(page) && validId.test(id ?? '') ? id : '',
    iterationId: page === 'projects' && branch === 'iterations' && validId.test(iterationId ?? '') ? iterationId : '',
    focusElements: page === 'projects' && params.get('section') === 'elements',
    attention: inAttention ? {
      projectId: validId.test(historyProjectId) ? historyProjectId : undefined,
      iterationId: validId.test(historyIterationId) ? historyIterationId : undefined,
      kind: attentionKind && Object.hasOwn(attentionLabels, attentionKind) ? attentionKind as TaskAttentionKind : undefined,
      ...(params.get('resolved') === '1' && { resolved: true }),
      returnScope: historyScope,
    } satisfies AttentionFilters : undefined,
    historyScope,
    turn: page === 'runs' ? params.get('turn') ?? undefined : undefined,
    interaction: page === 'runs' ? params.get('interaction') ?? undefined : undefined,
    focusOverview: page === 'runs' && (params.has('records') || params.has('review')),
    focusReview: page === 'runs' && params.has('review'),
    reviewItemId: page === 'runs' && validId.test(params.get('review') ?? '') ? params.get('review') ?? undefined : undefined,
    focusRecovery: page === 'runs' && params.has('recover'),
    evidence: page === 'runs' && evidenceStage && evidenceAttempt && /^\d{1,5}$/.test(evidenceStage) && /^[1-9]\d{0,5}$/.test(evidenceAttempt)
      ? { stage: Number(evidenceStage), attempt: Number(evidenceAttempt), path: params.get('path') ?? undefined } : undefined,
    executionFocus: page === 'runs' ? params.get('execution') ?? undefined : undefined }
}

export function pageHash(page: Page, id = '', iterationId?: string) {
  const path = id ? `/${page}/${id}` : `/${page}`
  return `#${path}${id && page === 'projects' && iterationId ? `/iterations/${iterationId}` : ''}`
}

export function taskHistoryHash({ projectId, iterationId, archived }: TaskHistoryScope, runId?: string) {
  const params = new URLSearchParams({ projectId, ...(iterationId && { iterationId }), ...(archived && { archived: '1' }) })
  return `${pageHash('runs', runId)}?${params}`
}

export function attentionHash({ projectId, iterationId, kind, resolved, returnScope }: AttentionFilters = {}, destination = pageHash('runs')) {
  const params = new URLSearchParams({ attention: '1', ...(projectId && { projectId }),
    ...(iterationId && { iterationId }), ...(kind && { kind }), ...(resolved && { resolved: '1' }),
    ...(returnScope && { historyProjectId: returnScope.projectId }),
    ...(returnScope?.iterationId && { historyIterationId: returnScope.iterationId }),
    ...(returnScope?.archived && { historyArchived: '1' }) })
  return `${destination}${destination.includes('?') ? '&' : '?'}${params}`
}
