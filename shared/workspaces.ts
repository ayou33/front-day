export type WorkspaceOption = {
  directory: string
  configuredIterationId?: string | null
  iterationId?: string
}

export type WorkspaceSharing = {
  directory: string
  workspaces: WorkspaceOption[]
  enabled: boolean
  mcpEnabled: boolean
  automatic?: { enabled: boolean; results: WorkspaceMcpSetup[] }
}

export type WorkspaceMcpSetup = { directory: string; file: string; issue?: string }

export const workspaceMcpMarker = '--octoday-managed'
export const legacyWorkspaceMcpMarker = '--front-day-managed'

export const workspaceMcpInstruction =
  '工作区上下文中的 agentGuides 是项目和迭代维护的指引。含 path 的指引应从当前工作目录读取该相对路径的文件。迭代只覆盖明确声明的本期例外。要素的 defaultUse 为 on-demand 时，仅在当前任务需要核对原文时读取；为 restricted 时，使用已有授权渠道。' +
  '开始处理任务前，调用 OctoDay 的 get_workspace_context 获取最新项目背景、当前迭代和要素索引，workspace 使用 GUI 中实际打开的工作区路径。需要资料全文时，按条目 ID 调用 read_workspace_element。长网页可根据返回的 sections 或 nextPage 指定 page。每轮新任务重新读取当前上下文。用户要继续 OctoDay 的任务或查看任务进度时，调用 list_workspace_tasks，提供任务标题关键词（未知时可省略）。只有一个匹配且没有更多候选时，直接按返回的 ID 调用 read_workspace_task。多个候选时，展示标题、状态和更新时间让用户选择，再读取结果。'
