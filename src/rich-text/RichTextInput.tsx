import { useId, useLayoutEffect, useRef, useState } from 'react'
import { links } from './links.ts'
import { RichImagePreview } from './RichImagePreview.tsx'
import { Fragment, Schema, Slice } from 'prosemirror-model'
import type { Node as EditorNode } from 'prosemirror-model'
import { EditorState, Plugin, TextSelection } from 'prosemirror-state'
import { Decoration, DecorationSet, EditorView } from 'prosemirror-view'
import { baseKeymap } from 'prosemirror-commands'
import { keymap } from 'prosemirror-keymap'
import { history, redo, undo } from 'prosemirror-history'
import 'prosemirror-view/style/prosemirror.css'
import '../styles/rich-text.css'
import { goalImageTypes, inlineParts, maxGoalImageBytes, maxGoalImages } from '../../shared/goal-images.ts'
import type { RichImage, RichTextValue } from './RichTextContent.tsx'
import { ErrorLine } from '../components/ui.tsx'

const schema = new Schema({ nodes: {
  doc: { content: 'inline*', whitespace: 'pre' },
  text: { group: 'inline' },
  image: { inline: true, group: 'inline', atom: true, draggable: false,
    attrs: { id: {}, src: {}, file: { default: null } },
    toDOM: node => ['span', { class: 'rich-image', contenteditable: 'false' },
      ['img', { src: node.attrs.src, alt: '任务图片', draggable: 'false', title: '点击预览' }],
      ['button', { type: 'button', 'aria-label': '移除图片', title: '移除图片', tabindex: '-1' }, '×']] },
} })

function documentFrom(value: RichTextValue) {
  return schema.nodes.doc.create(null, inlineParts(value.text, value.images).map(part =>
    typeof part === 'string' ? schema.text(part) : schema.nodes.image.create(part)))
}

function documentValue(doc: EditorNode): RichTextValue {
  let text = ''
  const images: RichImage[] = []
  doc.forEach(node => {
    if (node.isText) text += node.text
    else images.push({ id: node.attrs.id, src: node.attrs.src, file: node.attrs.file, offset: text.length })
  })
  return { text, images }
}

function linkDecorations(doc: EditorNode) {
  const decorations: Decoration[] = []
  doc.forEach((node, pos) => {
    if (node.text) for (const link of links(node.text)) decorations.push(Decoration.inline(pos + link.start, pos + link.end,
      { nodeName: 'a', class: 'rich-link', href: link.href, title: link.href, target: '_blank', rel: 'noreferrer' }))
  })
  return DecorationSet.create(doc, decorations)
}

const linkPlugin = new Plugin({
  state: { init: (_, state) => linkDecorations(state.doc), apply: (tr, previous) => tr.docChanged ? linkDecorations(tr.doc) : previous },
  props: { decorations(state) {
    const decorations = this.getState(state) ?? DecorationSet.empty
    const { from, empty } = state.selection
    const active = empty && decorations.find(from, from).find(link => link.from < from && from < link.to)
    return active ? decorations.add(state.doc, [Decoration.inline(active.from, active.to, { class: 'rich-link-editing' })]) : decorations
  } },
})

export function RichTextInput({ label, placeholder, value, onChange, autoFocus = false, maxLength = 100_000 }: {
  label: string; placeholder: string; value: RichTextValue; onChange: (value: RichTextValue) => void; autoFocus?: boolean; maxLength?: number
}) {
  const id = useId()
  const host = useRef<HTMLDivElement>(null)
  const editor = useRef<EditorView | null>(null)
  const latest = useRef({ value, onChange, maxLength })
  latest.current = { value, onChange, maxLength }
  const [error, setError] = useState('')
  const [preview, setPreview] = useState<string | null>(null)
  useLayoutEffect(() => {
    const blobUrls = new Set<string>()
    const newline = (state: EditorState, dispatch?: EditorView['dispatch']) => {
      dispatch?.(state.tr.insertText('\n').scrollIntoView())
      return true
    }
    const boundary = (end: boolean) => (state: EditorState, dispatch?: EditorView['dispatch']) => {
      dispatch?.(state.tr.setSelection(TextSelection.create(state.doc, end ? state.doc.content.size : 0)).scrollIntoView())
      return true
    }
    const view: EditorView = new EditorView(host.current!, {
      state: EditorState.create({ doc: documentFrom(latest.current.value), plugins: [history(), linkPlugin,
        keymap({ Enter: newline, 'Shift-Enter': newline, 'Mod-z': undo, 'Shift-Mod-z': redo, 'Mod-y': redo,
          'Mod-Home': boundary(false), 'Mod-End': boundary(true) }), keymap(baseKeymap)] }),
      attributes: { ...(autoFocus && { autofocus: '' }), role: 'textbox', 'aria-multiline': 'true', 'aria-labelledby': id, 'aria-describedby': id + '-hint',
        'data-placeholder': placeholder, 'aria-placeholder': placeholder, class: 'rich-input' },
      dispatchTransaction(tr) {
        const next = view.state.apply(tr)
        if (tr.docChanged) {
          const nextValue = documentValue(next.doc)
          if (nextValue.text.length > latest.current.maxLength) {
            setError(`最多可输入 ${latest.current.maxLength} 个字符`)
            return
          }
          latest.current.onChange(nextValue)
          setError('')
        }
        view.updateState(next)
      },
      handlePaste(view, event, slice) {
        const clipboard = event.clipboardData
        if (!clipboard) return false
        const files = Array.from(clipboard.files).filter(file => file.type.startsWith('image/'))
        if (!files.length) for (const item of clipboard.items) {
          const file = item.kind === 'file' && item.type.startsWith('image/') && item.getAsFile()
          if (file) files.push(file)
        }
        const text = (clipboard.getData('text/plain') || clipboard.getData('text/uri-list') || (files.length ? '' : slice.content.textBetween(0, slice.size, '\n'))).replace(/\r\n?/g, '\n')
        if (files.some(file => !goalImageTypes.some(type => type === file.type))) { setError('请粘贴 PNG、JPEG 或 WebP 图片'); return true }
        if (files.some(file => file.size > maxGoalImageBytes)) { setError('每张图片最大 3 MB'); return true }
        const { state } = view
        const retained = documentValue(state.tr.deleteSelection().doc).images.length
        if (retained + files.length > maxGoalImages) { setError(`最多可添加 ${maxGoalImages} 张图片`); return true }
        const nodes = files.map(file => {
          const src = URL.createObjectURL(file)
          blobUrls.add(src)
          return schema.nodes.image.create({ id: crypto.randomUUID(), src, file })
        })
        if (text) nodes.unshift(schema.text(text))
        if (nodes.length) view.dispatch(state.tr.replaceSelection(new Slice(Fragment.fromArray(nodes), 0, 0)).scrollIntoView())
        return true
      },
      handleClickOn(view, _pos, node, nodePos, event) {
        if (node.type.name !== 'image') return false
        if (!(event.target as Element).closest('button')) {
          setPreview(node.attrs.src)
          return false
        }
        view.dispatch(view.state.tr.delete(nodePos, nodePos + node.nodeSize))
        view.focus()
        return true
      },
      handleClick(_view, _pos, event) {
        const link = (event.target as Element).closest('a.rich-link')
        if (!link) return false
        event.preventDefault()
        if (event.ctrlKey || event.metaKey) window.open(link.getAttribute('href')!, '_blank', 'noopener,noreferrer')
        return false
      },
    })
    editor.current = view
    if (autoFocus) view.focus()
    return () => { editor.current = null; view.destroy(); blobUrls.forEach(url => URL.revokeObjectURL(url)) }
  }, [autoFocus, id, placeholder])

  useLayoutEffect(() => {
    const view = editor.current
    if (!view) return
    const doc = documentFrom(value)
    if (!view.state.doc.eq(doc)) view.dispatch(view.state.tr.replaceWith(0, view.state.doc.content.size, doc.content))
  }, [value])

  return <div className="field"><span id={id} onClick={() => editor.current?.focus()}>{label}</span>
    <div ref={host} className={value.text || value.images.length ? '' : 'rich-empty'} />
    <small id={id + '-hint'}>可粘贴图片，点击图片可预览；按住 Ctrl 或 ⌘ 点击链接可打开。</small><ErrorLine text={error} />
    <RichImagePreview src={preview} onClose={() => { setPreview(null); editor.current?.focus() }} />
  </div>
}
