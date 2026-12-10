export const promptContextLabels = {
  included: '随正文发送', excerpt: '随正文发送节选', reference: '随正文发送引用', 'on-demand': '可按需读取',
  excluded: '已排除', pending: '执行时确认', unavailable: '读取失败', inherited: '沿用原会话', removed: '发送移除提示',
  omitted: '未由系统拼入正文',
} as const

export type PromptContextStatus = keyof typeof promptContextLabels
export type PromptContextItem = { id: string; label: string; status: PromptContextStatus; detail?: string; link?: true }
export type PromptContextManifest = { mode: 'fresh' | 'resume' | 'custom'; items: PromptContextItem[] }
export type PromptContextComparison = { preview?: PromptContextManifest; submitted: PromptContextManifest }
