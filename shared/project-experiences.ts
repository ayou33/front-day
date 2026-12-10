import type { z } from 'zod'
import type { experienceFeedbackSchema, experienceRuleSchema, experienceSourceSchema, experienceStatusSchema } from './project-experience-schemas.ts'

export const experienceTextLimit = 600
export const experiencePromptBudget = 1800
export const experiencePromptLimit = 8

export type ExperienceRule = z.infer<typeof experienceRuleSchema>
export type ExperienceStatus = z.infer<typeof experienceStatusSchema>
export type ExperienceFeedback = z.infer<typeof experienceFeedbackSchema>
export type ExperienceSource = z.infer<typeof experienceSourceSchema> & {
  title: string; text: string; rootId: string; iterationId?: string; taskType?: string; turn?: number; turnId?: string
  verification?: 'test' | 'acceptance' | 'reported'
}
export type AppliedExperience = Pick<ExperienceRule, 'text'> & { id: string; revision: number }
export type ProjectExperience = ExperienceRule & AppliedExperience & {
  projectId: string; sources: ExperienceSource[]; status: ExperienceStatus
  guideNote?: string
  contentRevision?: number
  feedback: Record<ExperienceFeedback, number>
}

export type ExperienceSettings = {
  enabled: boolean; executorId: string; intervalHours: number; lookbackDays: number
  projects: { projectId: string; iterationId?: string; allowApi: boolean }[]
}
export type ExperienceScanState = {
  running: boolean; lastScan?: string; nextScan?: string; error?: string
}
export type ExperienceScanResult = { runs: number; created: number; more: boolean }
export type ExperiencePendingCount = { pending: number }
export type ExperienceOrigin = { turn?: string; scope: 'iteration' | 'project' | 'global'; taskType?: string }

export const experienceStatusLabels: Record<ExperienceStatus, string> = {
  pending: '待确认', active: '已启用', dismissed: '已忽略', disabled: '已停用',
}
