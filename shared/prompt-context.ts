export const promptContextLabels = {
  included: '正文随提示词发送', excerpt: '部分正文随提示词发送', reference: '资料入口随提示词发送', 'on-demand': 'Agent 可按需查阅',
  excluded: '不在本次资料范围内', pending: '执行时确定', unavailable: '未能读取正文', inherited: '继续使用原会话中的资料',
  removed: '已通知 Agent 此资料已移除或不可用', omitted: '系统未将此资料加进提示词',
} as const

export type PromptContextStatus = keyof typeof promptContextLabels
export type PromptContextItem = { id: string; label: string; status: PromptContextStatus; detail?: string; link?: true }
export type PromptContextManifest = { mode: 'fresh' | 'resume' | 'custom'; items: PromptContextItem[] }
export type PromptContextComparison = { preview?: PromptContextManifest; submitted: PromptContextManifest }
