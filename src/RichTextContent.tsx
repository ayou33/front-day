import { Fragment as ReactFragment, useState } from 'react'
import { find } from 'linkifyjs'
import { inlineParts } from '../shared/goal-images.ts'
import type { InlineImage } from '../shared/goal-images.ts'
import { RichImagePreview } from './RichImagePreview.tsx'
import './styles/rich-text.css'

export type RichImage = InlineImage & { src: string; file?: File }
export type RichTextValue = { text: string; images: RichImage[] }

export function links(text: string) {
  // Preserve offsets while treating surrounding Chinese punctuation as word boundaries.
  const searchable = text.replace(/[，。；！？、（）【】《》“”‘’]/g, ' ')
  return find(searchable, 'url', { defaultProtocol: 'https' }).filter(link => /^https?:\/\//i.test(link.href))
}

const maxLinkLabel = 42

/** Keep read-only URLs from turning into full-width blocks; the full URL stays in href and title. */
function linkLabel(value: string) {
  return value.length > maxLinkLabel ? `${value.slice(0, maxLinkLabel - 1)}…` : value
}

export function RichTextContent({ value }: { value: RichTextValue }) {
  const [preview, setPreview] = useState<string | null>(null)
  return <>
    <div className={value.images.length ? 'rich-content has-media' : 'rich-content'}>{inlineParts(value.text, value.images).map((part, index) => {
      if (typeof part !== 'string') return <a className="rich-image" key={part.id} href={part.src} target="_blank" rel="noreferrer"
        aria-label="预览任务图片" title="点击预览" onClick={event => {
          if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
          event.preventDefault()
          setPreview(part.src)
        }}><img src={part.src} alt="任务图片" /></a>
      let start = 0
      const nodes = links(part).map(link => {
        const before = part.slice(start, link.start)
        start = link.end
        return <ReactFragment key={link.start}>{before}<a className="rich-link" href={link.href} title={link.href} aria-label={link.value} target="_blank" rel="noreferrer">{linkLabel(link.value)}</a></ReactFragment>
      })
      return <ReactFragment key={index}>{nodes}{part.slice(start)}</ReactFragment>
    })}</div>
    <RichImagePreview src={preview} onClose={() => setPreview(null)} />
  </>
}
