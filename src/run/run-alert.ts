import type { Attempt, Run } from '../../shared/contracts.ts'

export type RunAlert = { kind: 'error' | 'warning' | 'info'; label: string; text: string }

const acceptanceLabels = { unchecked: '未自动验收', failed: '验收未通过', blocked: '验收受阻' } as const
const acceptanceFallback = { unchecked: '此阶段未配置自动验收。', failed: '阶段验收未通过。', blocked: '阶段验收受阻。' } as const

const text = (value?: string | null) => (value ?? '').trim()

// 同一个位置只放最需要处理的问题：操作错误优先，其次是任务级错误、当前尝试和阶段验收。
export function runAlert({ run, attempt, actionError = '' }: {
  run: Pick<Run, 'error'>
  attempt?: Pick<Attempt, 'error' | 'test' | 'analysisError' | 'acceptance'>
  actionError?: string
}): RunAlert | undefined {
  const action = text(actionError)
  if (action) return { kind: 'error', label: '任务错误', text: action }

  const task = text(run.error)
  if (task) return { kind: 'error', label: '任务错误', text: task }

  const failure = text(attempt?.error)
  if (failure) return { kind: 'error', label: '任务错误', text: failure }

  const test = attempt?.test
  const testError = text(test?.error)
  if (testError) return { kind: 'error', label: '任务错误', text: testError }
  if (test && test.code !== null && test.code !== 0) {
    return { kind: 'error', label: '任务错误', text: `测试命令退出码 ${test.code}${test.signal ? `（${test.signal}）` : ''}，测试未通过。` }
  }
  if (test?.signal) return { kind: 'error', label: '任务错误', text: `测试命令被信号 ${test.signal} 终止。` }

  const acceptance = attempt?.acceptance
  const acceptanceMessage = text(acceptance?.message)
  const unconfigured = acceptance?.status === 'unchecked' && (!acceptanceMessage || /^此阶段未配置自动验收[。.]?$/.test(acceptanceMessage))
  if (acceptance && acceptance.status !== 'passed' && !unconfigured) {
    return {
      kind: acceptance.status === 'unchecked' ? 'warning' : 'error',
      label: acceptanceLabels[acceptance.status],
      text: acceptanceMessage || acceptanceFallback[acceptance.status],
    }
  }

  const analysis = text(attempt?.analysisError)
  if (analysis) return { kind: 'warning', label: '任务警告', text: analysis }
  if (unconfigured) return { kind: 'info', label: '未配置自动验收', text: acceptanceMessage || acceptanceFallback.unchecked }

  return undefined
}
