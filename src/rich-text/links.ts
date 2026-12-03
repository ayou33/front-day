import { find } from 'linkifyjs'

export function links(text: string) {
  // Preserve offsets while treating surrounding Chinese punctuation as word boundaries.
  const searchable = text.replace(/[，。；！？、（）【】《》“”‘’]/g, ' ')
  return find(searchable, 'url', { defaultProtocol: 'https' }).filter(link => /^https?:\/\//i.test(link.href))
}
