import { Component, Suspense } from 'react'
import type { ReactNode } from 'react'
import { ErrorLine } from './ui.tsx'

export class PageBoundary extends Component<{ label: string; children: ReactNode }> {
  state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  render() {
    if (!this.state.failed) return <Suspense fallback={<div className="loading" role="status">正在读取{this.props.label}…</div>}>
      {this.props.children}
    </Suspense>
    return <div className="loading stack">
      <ErrorLine text="页面加载失败，请重新加载工作台。" />
      <div><button className="button" onClick={() => window.location.reload()}>重新加载</button></div>
    </div>
  }
}
