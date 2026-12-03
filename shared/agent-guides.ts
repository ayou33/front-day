import type { Dispatch, Iteration, Project, Resource, Stage } from './contracts.ts'

export const agentGuideModes = ['with-elements', 'guide-first'] as const
export const agentGuideModeLabels = { 'with-elements': '指引 + 同级要素', 'guide-first': '优先使用指引' } as const
export const agentGuideTextLimit = 16_000

export type GuideScope = { project: Project; iteration?: Iteration }
export type GuideTask = Pick<Dispatch, 'extraResourceIds' | 'apiExcluded'>
type GuideStage = Pick<Stage, 'allResources' | 'resourceIds'>

export function stageResourceIds(stage: GuideStage, task: GuideTask) {
  return [...new Set([...stage.resourceIds, ...(task.extraResourceIds ?? [])])]
}

export function agentGuides(scope: GuideScope) {
  return (['project', 'iteration'] as const).flatMap(level => {
    const guide = scope[level]?.agentGuide
    return guide ? [{ ...guide, level, id: `${level}:agent-guide`, label: level === 'project' ? '项目 Agent 指引' : '迭代 Agent 指引' }] : []
  })
}

export function resourceUse(resource: Resource, scope: GuideScope, stage: GuideStage, task: GuideTask) {
  if (task.extraResourceIds?.includes(resource.id)) return 'included'
  if (!stage.allResources) return stage.resourceIds.includes(resource.id) ? 'included' : 'unselected'
  const guide = (resource.iterationId ? scope.iteration : scope.project)?.agentGuide
  return guide?.mode === 'guide-first' ? 'on-demand' : 'included'
}

export function canShareGuide(guide: NonNullable<Project['agentGuide']>, level: 'project' | 'iteration',
  resources: Resource[], restricted: (resource: Resource) => boolean) {
  return guide.share === 'shared' && (guide.mode !== 'guide-first' || !resources.some(resource =>
    (resource.iterationId ? 'iteration' : 'project') === level && restricted(resource)))
}

export function apiGuideSourceRestricted(resource: Resource, task: GuideTask) {
  return resource.apiShare === 'excluded' || resource.apiShare === 'on-demand' || !!task.apiExcluded?.includes(resource.id)
}

export function sharedGuideScope<T extends GuideScope>(scope: T, resources: Resource[], restricted: (resource: Resource) => boolean,
  current?: GuideScope): T {
  const keep = (level: 'project' | 'iteration') => {
    const guide = scope[level]?.agentGuide
    const latest = current?.[level]?.agentGuide
    return guide && canShareGuide(guide, level, resources, restricted)
      && (!current || (latest && canShareGuide(latest, level, resources, restricted))) ? guide : undefined
  }
  return {
    ...scope,
    project: { ...scope.project, agentGuide: keep('project') },
    iteration: scope.iteration && { ...scope.iteration, agentGuide: keep('iteration') },
  }
}

export function hasHiddenGuides(original: GuideScope, visible: GuideScope) {
  return agentGuides(original).some(({ level }) => !visible[level]?.agentGuide)
}
