import type { Run } from '../../shared/contracts.ts'
import { goalImageUrl } from '../../shared/goal-images.ts'
import type { GoalImageContent } from '../../shared/goal-images.ts'
import type { RichTextValue } from '../rich-text/RichTextContent.tsx'

export function taskGoalValue(run?: Pick<Run, 'id' | 'goal' | 'goalImages'>): RichTextValue {
  return { text: run?.goal ?? '', images: run?.goalImages?.map(image => ({ ...image, src: goalImageUrl(run.id, image.id) })) ?? [] }
}

export async function taskGoalPayload(value: RichTextValue) {
  const goal = value.text.trim()
  const leading = value.text.length - value.text.trimStart().length
  const goalImages = await Promise.all(value.images.map(async image => {
    const ref = { id: image.id, offset: Math.max(0, Math.min(goal.length, image.offset - leading)) }
    const file = image.file
    if (!file) return ref
    const data = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result).split(',')[1])
      reader.onerror = () => reject(new Error('无法读取粘贴的图片，请重新粘贴'))
      reader.readAsDataURL(file)
    })
    return { ...ref, content: { mimeType: file.type as GoalImageContent['mimeType'], data } }
  }))
  return { goal: goal || undefined, goalImages }
}
