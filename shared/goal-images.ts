export const goalImageTypes = ['image/png', 'image/jpeg', 'image/webp'] as const
export const maxGoalImages = 3
export const maxGoalImageBytes = 3 * 1024 * 1024
export type GoalImageContent = { mimeType: typeof goalImageTypes[number]; data: string }
export type InlineImage = { id: string; offset: number }

/** Offsets count UTF-16 code units in the plain text, excluding images. */
export function inlineParts<T extends InlineImage>(text: string, images: readonly T[]): (string | T)[] {
  const parts: (string | T)[] = []
  let start = 0
  for (const image of images) {
    const end = Math.min(text.length, Math.max(start, image.offset))
    if (end > start) parts.push(text.slice(start, end))
    parts.push(image)
    start = end
  }
  if (start < text.length) parts.push(text.slice(start))
  return parts
}

export function goalImageUrl(runId: string, imageId: string) {
  return `/api/runs/${encodeURIComponent(runId)}/images/${encodeURIComponent(imageId)}`
}
