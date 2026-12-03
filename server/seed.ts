import { createHash } from 'node:crypto'
import type { Stage, Template } from '../shared/contracts.ts'

function agentStage(name: string, mode: Stage['mode'], prompt: string, options: Pick<Partial<Stage>, 'advance' | 'delegate'> = {}): Stage {
  return { name, kind: 'agent', mode, prompt, engineId: '', resourceIds: [], allResources: true,
    advance: 'auto', testCommand: null, analyzeTest: false, ...options }
}

export const frontendDelivery: Template = {
  id: 'frontend-delivery', name: '前端交付',
  description: '先核对需求和验收范围，人工放行后实现，再执行阶段或项目配置的测试命令。',
  stages: [
    agentStage('交付范围与验收', 'ask', '对照需求、设计、接口和当前实现，列出要修改的页面或组件、交互状态、数据依赖和需保留的行为。按场景写出可观察的验收标准及验证方法，给出受影响的文件和需要在放行前确认的问题。', { advance: 'manual', delegate: true }),
    agentStage('实现与自检', 'agent', '根据上一阶段确认的交付范围实施。沿用仓库的组件、样式与数据约定，处理需求涉及的正常、加载、空和失败状态。用可用的检查验证关键行为，列出改动位置、验证结果和下一阶段仍需核对的场景。', { delegate: true }),
    { name: '执行项目测试', kind: 'test', prompt: '', engineId: '', mode: '', resourceIds: [], allResources: false, advance: 'auto', testCommand: null, analyzeTest: false },
  ],
}

export const builtinTemplates: Template[] = [
  {
    id: 'requirements-brief', name: '需求整理', description: '梳理资料与待确认项，并把开发所需的 Agent 文档写入工作区。',
    stages: [
      agentStage('梳理需求与证据', 'ask', '从原始资料和当前项目提炼目标、角色、场景、边界、依赖和约束。给关键结论附上资料名称或代码路径，标记资料冲突与缺口。把已确认需求、推断和待决定事项分开，给出各主要场景可观察的验收条件。', { delegate: true }),
      agentStage('写入 Agent 开发文档', 'agent', '依据上一阶段和原始资料，在任务工作区实际新建或更新 Markdown 开发文档。优先用任务指定路径或更新同主题文档；没有既有约定时，保存到 docs/requirements/ 下，以需求主题命名。仅修改本次需求文档，保留业务代码和仓库级 Agent 指令。文档写明范围与排除项、用户流程和状态、接口与依赖、异常边界、可执行的验收步骤和待确认事项。关键决定必须确认才可定稿时，写明阻塞项。保存后重新读取核对内容，汇报相对路径与待确认项。'),
    ],
  },
  {
    id: 'issue-overview', name: 'Issue 概览', description: '把 Issue 来源整理成去重清单，标注影响、证据和处理顺序。',
    stages: [
      agentStage('收集与去重', 'ask', '从任务提供的来源提取 Issue 编号或链接、现象、影响范围、复现条件、原始状态和报告时间。合并明确重复的记录并保留来源，疑似重复单独标记。注明无法访问的来源和缺失字段，并将原始状态与推断区分开。', { delegate: true }),
      agentStage('分级与排队', 'ask', '基于去重后的清单给出处理顺序。每项写明编号或链接、分类、状态、影响、优先级与理由、证据置信度和下一步。优先考虑关键流程受阻与影响面，缺乏证据的条目标明待核实。最后列出最多三项应优先处理的 Issue 和原因，保留当前判断所依据的范围。'),
    ],
  },
  {
    id: 'issue-fix', name: 'Issue 修复', description: '根据证据定位问题，在工作区完成修复，再复测原场景和相关行为。',
    stages: [
      agentStage('定位与复现', 'ask', '从指定 Issue 提取预期、实际现象和最小触发条件。结合日志、调用链和现有测试定位受影响代码，使用项目允许的只读方式核对复现。记录根因证据、无法验证的假设、建议修复位置及需要回归的行为。', { delegate: true }),
      agentStage('修复与回归', 'agent', '核对上一阶段的根因证据，完成符合项目约定的最小修复。需要时补充能捕获原问题的回归用例。按项目允许的方式验证原始触发场景和关联行为，记录实际命令、结果、相关文件及验证限制。', { delegate: true }),
    ],
  },
  {
    id: 'issue-triage', name: '问题分析', description: '只读核对现象和根因，给出有证据的修复建议与验证清单。',
    stages: [
      agentStage('建立证据链', 'ask', '核对实际现象、环境差异、日志、调用路径和相关变更，给证据附上来源。按可能性列出根因假设，说明验证手段和预期观察，记录已实测结果及剩余盲点。', { delegate: true }),
      agentStage('判定根因与方案', 'ask', '沿用并核对上一阶段的证据，指出已证实的根因、证据不足的假设和排除项。根因未确定时列出最有区分度的下一项检查。给出与已知证据匹配的修复方案，说明影响、取舍和推荐顺序，并附回归验证清单。'),
    ],
  },
  {
    id: 'implementation-plan', name: '实施计划', description: '先摸清项目约束和依赖，再给出实施顺序、验证和回滚步骤。',
    stages: [
      agentStage('核对现状与依赖', 'ask', '根据目标和仓库现状定位受影响的模块、入口、接口、数据与测试。记录应遵循的项目约定、上下游依赖、已有可复用能力及其路径，标出会影响方案的未决事项。', { delegate: true }),
      agentStage('编排实施与验收', 'plan', '输出可交给下一位开发者执行的计划。按依赖顺序列出任务，每项包含目标、涉及的文件或模块、具体调整与验证方式；标记可并行项、人工决策点与回滚步骤。对无法从资料确认的方案前提注明待确认。'),
    ],
  },
]

// Canonical hashes of the original seeded values. Only these exact defaults are upgraded.
const legacyTemplateHashes = new Map([
  ['frontend-delivery', '03de46ccc2095924db8a628f52a91446d7a328f1de356c25dbcd4b7baa49bd89'],
  ['requirements-brief', 'fbf08cd591dd92620496d2d3bb8ea81f5da277f6d84ea12c8106f87283e1535a'],
  ['issue-overview', 'e0ca7a260af336bd4a77f26a9f2d85174ca438ca632799d151ef0b4aea34fc4f'],
  ['issue-fix', '2c13fe0ad5ede0963e7da1cc176bfc004f8d2d15ca36de3beeddcd2ca3579549'],
  ['issue-triage', '851dcf64410a1cc78e0ab2cd27f467d14bc5ccdd3d815fab99accaf6b29f1228'],
  ['implementation-plan', '2301f5bc67b0d871d3cdf90d0b4f29c25e542e9bf44b6ebf72bf0331fc2d7e55'],
])

export function isLegacyBuiltinTemplate({ id, ...config }: Template) {
  const json = JSON.stringify(config, (_, value: unknown) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0))
      : value)
  return createHash('sha256').update(json).digest('hex') === legacyTemplateHashes.get(id)
}
