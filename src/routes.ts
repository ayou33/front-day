import { Activity, BookOpen, Cable, CalendarRange, Folder, GitFork, KeyRound, LifeBuoy, Settings } from 'lucide-react'

export const pages = {
  projects: { label: '项目', icon: Folder },
  runs: { label: '任务记录', icon: Activity },
  experiences: { label: '经验与学习', icon: BookOpen },
  plans: { label: '计划', icon: CalendarRange },
  settings: { label: '引擎与 API', icon: Cable },
  templates: { label: '流水线模板', icon: GitFork },
  accounts: { label: '资源账户', icon: KeyRound },
  preferences: { label: '配置', icon: Settings },
  help: { label: '帮助', icon: LifeBuoy },
}
export type Page = keyof typeof pages

export function readRoute(hash: string) {
  const [path, query] = hash.slice(1).split('?')
  const params = new URLSearchParams(query)
  const [page, id, branch, iterationId] = path.split('/').filter(Boolean)
  const validId = /^[a-z0-9-]{1,100}$/i
  return { page: (page && Object.hasOwn(pages, page) ? page : 'projects') as Page,
    id: ['projects', 'runs'].includes(page) && validId.test(id ?? '') ? id : '',
    iterationId: page === 'projects' && branch === 'iterations' && validId.test(iterationId ?? '') ? iterationId : '',
    focusElements: page === 'projects' && params.get('section') === 'elements',
    turn: page === 'runs' ? params.get('turn') ?? undefined : undefined,
    interaction: page === 'runs' ? params.get('interaction') ?? undefined : undefined,
    focusOverview: page === 'runs' && params.has('records'),
    executionFocus: page === 'runs' ? params.get('execution') ?? undefined : undefined }
}

export function pageHash(page: Page, id = '', iterationId?: string) {
  const path = id ? `/${page}/${id}` : `/${page}`
  return `#${path}${id && page === 'projects' && iterationId ? `/iterations/${iterationId}` : ''}`
}
