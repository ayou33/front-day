import { createPortal } from 'react-dom'
import { Dialog } from '../components/ui.tsx'

/** Modal preview shared by the editor and the read-only renderer. */
export function RichImagePreview({ src, onClose }: { src: string | null; onClose: () => void }) {
  if (!src) return null
  return createPortal(
    <Dialog title="图片预览" note="按 Esc 关闭" wide onClose={onClose}>
      <div className="rich-image-preview"><img src={src} alt="任务图片预览" /></div>
    </Dialog>,
    document.body,
  )
}
