import { z } from 'zod'
import { experienceTextLimit } from './project-experiences.ts'

const id = z.string().min(1).max(100)
export const experienceRuleSchema = z.object({
  text: z.string().trim().min(1, '请输入经验正文').max(experienceTextLimit),
  iterationId: id.optional(),
  taskType: z.string().trim().min(1).max(100).optional(),
})
export const experienceStatusSchema = z.enum(['pending', 'active', 'dismissed', 'disabled'])
export const experienceFeedbackSchema = z.enum(['helpful', 'inapplicable'])
export const experienceUpdateSchema = experienceRuleSchema.extend({
  status: experienceStatusSchema, revision: z.number().int().positive().safe(), global: z.boolean().optional(),
  projectId: id.optional(),
})
export const experienceSourceSchema = z.object({ runId: id, seq: z.number().int().positive().safe().optional() })

export const experienceSettingsSchema = z.object({
  enabled: z.boolean(), executorId: z.string().max(100), intervalHours: z.number().int().min(1).max(168),
  lookbackDays: z.number().int().min(1).max(90),
  projects: z.array(z.object({ projectId: id, iterationId: id.optional(), allowApi: z.boolean() })).max(100)
    .refine(items => new Set(items.map(item => item.projectId)).size === items.length, '每个项目只能配置一个扫描范围'),
})

export const experienceOriginSchema = z.object({
  turn: z.string().min(1).max(160).optional(), scope: z.enum(['iteration', 'project', 'global']), taskType: experienceRuleSchema.shape.taskType,
})
