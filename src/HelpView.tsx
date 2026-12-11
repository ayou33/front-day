import { BookOpen, Cable, CalendarRange, Database, FolderKanban, GitBranch, GitFork, KeyRound, Lightbulb, ListTodo, Network, PlayCircle, Rocket, Sparkles } from 'lucide-react'
import { promptContextLabels } from '../shared/prompt-context.ts'
import { DisclosureSummary, SectionHeading } from './components/ui.tsx'
import './styles/help.css'

const topicGroups = [
  { id: 'start', label: '上手与资料', topics: [
    { id: 'start', label: '快速开始' },
    { id: 'projects', label: '项目、迭代与要素' },
    { id: 'accounts', label: '资源账户' },
  ] },
  { id: 'tasks', label: '任务与交付', topics: [
    { id: 'tasks', label: '创建任务' },
    { id: 'execution', label: '执行与验收' },
    { id: 'continuations', label: '任务记录、续改与归档' },
    { id: 'plans', label: '月历与任务总结' },
  ] },
  { id: 'setup', label: '配置与协作', topics: [
    { id: 'engines', label: '引擎与 API' },
    { id: 'templates', label: '流水线模板' },
    { id: 'optimizer', label: '提示词与优化' },
    { id: 'experience', label: '经验与学习' },
    { id: 'sharing', label: '共享上下文' },
  ] },
  { id: 'maintenance', label: '维护与排查', topics: [
    { id: 'data', label: '数据、偏好与维护' },
    { id: 'faq', label: '常见问题' },
  ] },
]

export function HelpView() {
  function jump(id: string) {
    const section = document.getElementById(`help-${id}`)
    section?.focus({ preventScroll: true })
    section?.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' })
  }
  return <>
    <SectionHeading title="帮助" description="从登记项目、运行任务到交付、配置和维护，按需要查阅。" />
    <div className="help-layout">
      <nav className="panel help-nav" aria-label="帮助目录">
        {topicGroups.map(group => <div key={group.id} className="help-nav-group" role="group" aria-labelledby={`help-nav-${group.id}`}>
          <div id={`help-nav-${group.id}`} className="help-nav-label">{group.label}</div>
          {group.topics.map(topic => <button key={topic.id} type="button" onClick={() => jump(topic.id)}>{topic.label}</button>)}
        </div>)}
      </nav>
      <div className="help-content">
        <section className="panel help-section" id="help-start" tabIndex={-1}>
          <div className="panel-header"><div className="icon-heading"><div className="section-icon"><Rocket size={20} /></div>
            <div><h2>快速开始</h2><p>登记一个项目，运行首个只读任务，确认工作台和 Agent 已连通。</p></div></div></div>
          <div className="help-body">
            <section className="help-subsection">
              <h3>运行工作台</h3>
              <ul className="help-list">
                <li>本机需要 Node.js 24 或更高版本及 pnpm。首次使用时在 OctoDay 仓库根目录运行 <code>pnpm install</code> 安装依赖。运行 <code>pnpm octoday dev</code> 启动开发服务，或 <code>pnpm build</code> 后用 <code>pnpm octoday start</code> 运行构建结果。</li>
                <li>在交互式启动终端按 <kbd>Ctrl+C</kbd> 停止服务。若还有任务在执行、等待处理或排队，终端会提示确认。按 <kbd>Y</kbd> 中断任务并退出，按 <kbd>N</kbd> 或等待 10 秒可取消退出。没有待处理任务时会直接退出。</li>
                <li>工作台默认运行在 <code>http://127.0.0.1:4317</code>，只接受本机访问；需要换端口时设置环境变量 <code>OCTODAY_PORT</code>。</li>
                <li>菜单顶部的 OctoDay 标志和浏览器标签页都使用亮蓝色日历「8」图标。点击菜单顶部的标志可回到「项目与迭代」。</li>
                <li>升级后会继续读取已有的本地数据库、偏好与 MCP 连接。新安装默认使用 <code>.octoday/</code> 和 <code>.octoday.preferences.json</code>。旧版启动脚本和 <code>FRONT_DAY_*</code> 环境变量仍可使用。</li>
                <li>首个只读任务需要本机 Codex。用启动工作台的同一个系统账户和终端环境登录，便于工作台找到 CLI 和认证。日常任务也可使用其他本机引擎或厂商 API，见「引擎与 API」。</li>
              </ul>
            </section>
            <section className="help-subsection">
              <h3>运行首个只读任务</h3>
              <p className="help-text">登记项目后，打开「新建任务」旁的下拉选项，选择「运行只读任务」。项目总览、项目详情和迭代详情都提供这个入口。核对工作目录和任务归属，等本机 Codex 的只读会话检查通过后，编辑示例目标并点击「开始只读任务」。缺少 CLI 或登录时，按窗口提示修复并重新检查，目标和附件会保留。任务使用只读沙箱、拒绝提升权限，且不运行项目测试命令。执行输出与文件依据可在「执行过程」查看。</p>
            </section>
            <section className="help-subsection">
              <h3>日常任务的基本流程</h3>
              <ol className="help-steps">
                <li><div><strong>登记项目</strong><p>在「项目与迭代」选择本地目录并填写名称。可以顺手补充项目背景（范围、技术约定、限制、验收）和测试命令，同项目的新任务会自动复用。</p></div></li>
                <li><div><strong>补充要素</strong><p>按需求、设计、接口、规范、测试等类型添加要素。支持文本、URL、本地文件或文件夹，并可填写解析说明。</p></div></li>
                <li><div><strong>配置执行器</strong><p>展开全局导航的「配置」，在「引擎与 API」检查本机引擎连接，或添加并检测厂商 API。「流水线模板」「资源账户」和「设置」也在此分组。</p></div></li>
                <li><div><strong>新建任务</strong><p>在项目或迭代卡片中点击「新建任务」，填写目标、选择任务类型；需要时指定执行器、授权模式或流水线模板。默认自动选择本机可用引擎。</p></div></li>
                <li><div><strong>跟进执行</strong><p>任务详情会实时显示消息、工具调用和测试结果；审批、提问或阶段放行会暂停等待处理。</p></div></li>
              </ol>
            </section>
          </div>
        </section>

        <section className="panel help-section" id="help-projects" tabIndex={-1}>
          <div className="panel-header"><div className="icon-heading"><div className="section-icon"><FolderKanban size={20} /></div>
            <div><h2>项目、迭代与要素</h2><p>项目保存长期背景和通用要素，迭代补充当期范围。</p></div></div></div>
          <div className="help-body">
            <section className="help-subsection">
              <h3>项目背景与测试命令</h3>
              <p className="help-text">在项目页点「编辑项目背景」填写，保存一次后同项目的新任务会自动使用。各项都可以留空，留空时 Agent 会从工作目录自行探索。</p>
              <div className="help-table-wrap">
                <table className="help-table">
                  <thead><tr><th scope="col">字段</th><th scope="col">写什么</th></tr></thead>
                  <tbody>
                    <tr><td>项目说明</td><td>项目做什么，主要使用者是谁。</td></tr>
                    <tr><td>项目范围</td><td>覆盖的业务、模块和明确排除的范围。</td></tr>
                    <tr><td>技术与约定</td><td>技术栈、目录入口、代码和协作约定。</td></tr>
                    <tr><td>限制与边界</td><td>兼容性、权限、数据和应保持的行为。</td></tr>
                    <tr><td>验收与验证</td><td>验收标准、测试方式和参考结果。</td></tr>
                  </tbody>
                </table>
              </div>
              <p className="help-text">登记项目时还可以配置「测试命令」。它用于模板中的测试命令阶段和「运行项目测试」验收；阶段留空时沿用这里的命令。</p>
            </section>
            <section className="help-subsection">
              <h3>迭代与任务归属</h3>
              <ul className="help-list">
                <li>从主菜单进入「项目与迭代」时，多个未归档项目会显示在「项目总览」。按每个项目最早的未完成排期截止日排序，没有未完成排期的放在最后。截止显示为「逾期+天数」「今日」「明日」或具体日期，逾期沿用月历规则。没有未完成排期且当前迭代已完成时显示「已完成」。</li>
                <li>点总览行首的项目或当前迭代名称可打开对应详情。下方最多显示 5 条最近任务，排除已归档任务和已归档迭代的任务。同一会话只出现一次，点击可打开最新一轮。右侧可查看该项目的「待我处理」或直接「新建任务」，新建时沿用该项目的默认工作区和迭代。</li>
                <li>项目详情顶部可打开当前激活迭代，项目与迭代详情都在上方展示各自范围内的最近任务和待处理事项。背景、要素、共享和迭代管理在下方。左侧可跨项目切换迭代，窄屏时点「切换项目或迭代」展开导航。</li>
                <li>只有一个未归档项目时，主菜单直接打开该项目。没有未归档项目时，页面突出「登记项目」。从任务、计划等页面进入时，会直接打开链接指向的项目或迭代。</li>
                <li>页面左侧的「迭代」按项目列出开放的迭代，可以直接打开。每组将已激活的迭代放在最上方。</li>
                <li>设有排期的迭代会在详情中显示起止日期，当天排期只显示一个日期，格式与任务概览一致。标题旁仍显示截止信息。需要调整日期时，打开「编辑迭代」。</li>
                <li>在迭代页维护本次需求、设计、接口或验收资料。从迭代卡片新建任务时，任务同时继承项目和该迭代的资料。卡片上方操作区提供「返回项目」、新建任务及适用的激活或恢复操作，第二组只显示归档、编辑和删除图标。流水线阶段可以选择本阶段所需的要素。</li>
                <li>每个项目最多激活一个迭代。当前没有激活迭代时，新建迭代自动激活。</li>
              </ul>
            </section>
            <section className="help-subsection">
              <h3>添加和分类要素</h3>
              <ul className="help-list">
                <li>「项目要素」和「迭代要素」的标题后显示各自的要素数量，默认收起。点「展开」可查看四列要素卡片，区域较窄时会自动减少列数。添加要素并保存后，或从任务上下文打开要素时，卡片会自动展开显示。</li>
                <li>在对应层级点「添加要素」，选择文本、URL 或本地路径。项目内文件与文件夹使用相对路径，项目外资料使用本机绝对路径。</li>
                <li>URL 要素默认提供链接。勾选「任务开始时读取内容」后，OctoDay 会在准备任务资料时提取网页正文。长文档会提供节选和章节入口，Agent 可通过资料索引分段读取。需要登录的地址可绑定「资源账户」。使用厂商 API 时，还会遵循该要素的「厂商 API 传送方式」。</li>
                <li>本机 Agent 可通过终端读取任务资料索引和详情链接。你也可以在运行 OctoDay 的电脑上点击链接，在浏览器标签页里查看 JSON；如果链接预览提示「请从本机工作台地址访问」，请将完整地址粘贴到浏览器地址栏打开。</li>
                <li>要素卡片最多预览两行内容。点击卡片可在编辑窗口查看完整内容，已归档的项目或迭代会打开只读详情。要素类型显示在卡片底部，可自定义。填写说明后，将鼠标悬停在名称右侧的书形图标上，或用键盘聚焦图标，即可预览说明。</li>
              </ul>
              <div className="help-table-wrap">
                <table className="help-table">
                  <thead><tr><th scope="col">分组</th><th scope="col">类型</th><th scope="col">适合放什么</th></tr></thead>
                  <tbody>
                    <tr><td rowSpan={4}>需求与设计</td><td>需求</td><td>目标、业务规则和适用范围。</td></tr>
                    <tr><td>设计</td><td>页面设计稿、交互和适配说明。</td></tr>
                    <tr><td>模板</td><td>可复用的页面、组件或代码骨架。</td></tr>
                    <tr><td>参考</td><td>用于对照的案例、旧实现或相关说明。</td></tr>
                    <tr><td rowSpan={3}>开发与联调</td><td>接口</td><td>接口契约、调用方式和数据示例。</td></tr>
                    <tr><td>开发约定</td><td>技术约束、项目规范和兼容范围。</td></tr>
                    <tr><td>规范</td><td>需要遵循的编码、设计或协作标准。</td></tr>
                    <tr><td rowSpan={3}>验证与交付</td><td>测试</td><td>复现步骤、测试用例或测试数据。</td></tr>
                    <tr><td>验收</td><td>交付判定条件和验证结果。</td></tr>
                    <tr><td>发布与交付</td><td>发布方式、交付物及回滚说明。</td></tr>
                    <tr><td>其他</td><td>其他</td><td>以上都不合适时使用，也可以自定义类型。</td></tr>
                  </tbody>
                </table>
              </div>
            </section>
            <section className="help-subsection">
              <h3>选择本地文件或文件夹</h3>
              <p className="help-text">选择本地路径时，可用「下载」和「桌面」打开对应目录，在快捷栏按名称过滤当前列表。「显示隐藏项」默认勾选，取消勾选会隐藏以 <code>.</code> 开头的文件和文件夹。把文件或完整路径拖到地址栏下方的列表中可以定位。浏览器没有提供原始路径时，弹窗会在当前目录、项目目录、桌面、下载及其子目录中按名称和文件大小查找，找到后请选择候选路径，再点底部按钮确认。查找最多检查 800 个目录，跳过 Git 元数据、依赖目录和目录链接，磁盘根目录只查当前层。文件在其他目录时，可切到文件所在目录重新拖入，或复制完整路径到地址栏后点「前往」。</p>
            </section>
            <section className="help-subsection">
              <h3>项目与迭代 Agent 指引</h3>
              <ul className="help-list">
                <li>每个项目和迭代各有一张 Agent 指引卡片。在对应卡片点「添加指引」，可以填写 Markdown 正文，或选「引用工作区文件」后点「选择文件」。文件引用保存工作区相对路径，本机 Agent 会在任务工作区读取文件当前内容。直接填写的正文最多 16000 个字符。</li>
                <li>新选取的文件默认仅供工作台本机执行器使用。开启共享后，厂商 API 通过有权限的资料工具读取，共享工作区 MCP 提供相对路径。文件在当前 worktree 中缺失时，任务会提示并恢复使用同级要素。</li>
                <li>「指引 + 同级要素」会同时使用指引和该级要素。「优先使用指引」会把该级其他要素改为按需读取，项目背景、迭代说明和测试命令仍会传入。</li>
                <li>在迭代页展开「要素来源与适用阶段」，可分别查看「继承自项目」和「本迭代要素」的使用方式。迭代指引的「优先使用指引」只影响本迭代要素，继承的项目要素仍按项目设置使用。</li>
                <li>需要核对原始资料时，在新建或编辑任务的资料范围中勾选「本任务追加此要素」，也可在流水线模板里为某阶段明确勾选。清空指引正文或文件路径并保存可移除指引。</li>
                <li>「任务上下文」可核对指引和阶段资料使用方式。自定义阶段提示词按保存的正文发送，关联指引仍可从资料索引读取。</li>
                <li>关闭指引的「允许用于厂商 API 和共享工作区」后，工作台的本机执行器仍可使用。厂商 API 会同时检查同级要素的传送限制，优先指引受限时按常规选择有权限的要素。</li>
              </ul>
            </section>
            <section className="help-subsection">
              <h3>激活、归档与删除</h3>
              <ul className="help-list">
                <li><strong>激活迭代</strong>。在迭代详情点「激活迭代」。激活的迭代是工作区和新建任务的默认迭代。</li>
                <li><strong>归档迭代</strong>。等迭代内的执行结束或停止后，在迭代详情点「归档迭代」。迭代会取消激活，其下任务标为「随迭代归档」，要素和历史仍可查看。从「迭代管理 → 已归档迭代」恢复后可按需激活，原先单独归档的任务仍保持归档。</li>
                <li><strong>归档项目</strong>。等项目内的执行结束或停止后，在项目详情点「归档项目」。项目转为只读，直属任务、迭代和迭代内任务随项目归档。展开左侧「已归档项目」，打开项目并点「恢复项目」，即可恢复仅受项目归档影响的记录。原先单独归档的迭代或任务仍保持归档。已授权的历史仍可通过 MCP 读取。</li>
                <li><strong>删除项目</strong>。只有已归档的项目可以删除。从左侧「已归档项目」打开详情，点「删除项目」，核对范围后点「继续删除」，输入完整项目名称，再点「永久删除项目」。这会清理该项目的迭代、要素、任务及其日志和附件、排期、经验和共享配置，项目目录和本地文件会保留。</li>
                <li><strong>删除迭代</strong>。删除迭代会清理该迭代的要素。</li>
              </ul>
            </section>
          </div>
        </section>

        <section className="panel help-section" id="help-accounts" tabIndex={-1}>
          <div className="panel-header"><div className="icon-heading"><div className="section-icon"><KeyRound size={20} /></div>
            <div><h2>资源账户</h2><p>为需要登录的在线要素配置访问凭据。</p></div></div></div>
          <div className="help-body">
            <ul className="help-list">
              <li>在「资源账户」选择「添加账户」或编辑已有账户。点击「保存账户」后，列表会刷新并显示保存后的账户。</li>
              <li>支持 Basic、Bearer 和自定义请求头；账户与 URL 的协议、主机和端口必须一致。</li>
              <li>凭据可以保存在本机（加密），也可以只填写环境变量名，执行时从启动终端读取。</li>
              <li>账户的「说明」会在读取绑定资料时一并交给 Agent，说明这个账户的用途。</li>
              <li>URL 读取接受文本、HTML 和 JSON，单个响应最多 1 MB。超限或网页响应没有可提取的静态正文时，会提示资料未读到并保留原链接。密码和抓取内容中的密钥不会出现在日志中。</li>
            </ul>
          </div>
        </section>

        <section className="panel help-section" id="help-tasks" tabIndex={-1}>
          <div className="panel-header"><div className="icon-heading"><div className="section-icon"><ListTodo size={20} /></div>
            <div><h2>创建任务</h2><p>填写目标、确定资料范围，再选择立即执行或保存待开始。</p></div></div></div>
          <div className="help-body">
            <section className="help-subsection">
              <h3>任务目标、范围与验收条件</h3>
              <ul className="help-list">
                <li><strong>任务归属</strong>。从项目页新建时默认沿用工作区的「共享迭代」设置。可在「迭代-迭代名称」和「项目」之间切换；选择「项目」时使用项目级上下文。从迭代页新建时，任务归入该迭代。</li>
                <li><strong>任务名称（可选）</strong>。用于任务记录和任务详情。留空时会从目标首行生成简短名称，跳过网页链接。保存为待开始后，可在「编辑任务」中修改名称。</li>
                <li><strong>排期（可选）</strong>。新建或编辑项目直属的待开始任务时，可以填写开始日期和交付日期。用快捷选项选中今天时，开始日期为空会自动填入今天。其他情况下，留空的开始日期按交付日期计算。交付日期不能早于开始日期，清空交付日期会移除排期。归入迭代的任务随迭代排期展示。重试和续改沿用原任务的排期。</li>
                <li><strong>在任务概览管理排期</strong>。打开项目直属任务详情的「任务概览」，未排期时点「设置排期」，已有排期时点日期旁的「编辑排期」。开始日期和交付日期可以补录过去的日期，任务开始或结束后仍可操作。从续改记录操作时，排期会写回原任务并同步到月历。归档项目或任务的排期在这里只读。</li>
                <li><strong>移除任务排期</strong>。在「编辑排期」中点「移除排期」并确认。交付日期、排期状态、备注和延期说明会清除，月历会移除关联计划，任务及执行、验收记录会保留。之后可以重新设置排期。</li>
                <li><strong>任务目标</strong>。在带边框的输入框中填写目标，可以粘贴文字和图片。开启提示词优化后，可以把目标交给执行器改写得更具体，再决定是否采用。</li>
                <li>自动生成的 Agent 提示词在开头显示手动填写的「任务名称」，中间列出适用的指引、背景资料和阶段要求，最后提供完整的「任务目标」。</li>
                <li><strong>任务类型</strong>。作为执行指引写入提示词，留空时由 Agent 根据目标判断，也可以填自定义类型。</li>
                <li><strong>补充信息（可选）</strong>。这次的范围、本次需求、这次的限制、参考资料和预期输出，只对本次任务生效。</li>
                <li><strong>目标验收（可选）</strong>。默认手动验收；可以改为「验证文件改动」，由 Agent 核对实际改动，或「运行项目测试」，执行项目配置的测试命令。</li>
                <li><strong>验收清单（可选）</strong>。在新建任务或编辑待开始任务时添加可逐项检查的要求。清单随任务目标交给 Agent，执行结束后可在「任务概览 → 本轮逐项验收」记录实际结论。</li>
                <li><strong>执行设置（可选）</strong>。指定执行器、授权模式和流水线模板，不填则沿用偏好和引擎设置。</li>
              </ul>
              <div className="help-table-wrap">
                <table className="help-table">
                  <thead><tr><th scope="col">任务类型</th><th scope="col">适用场景</th></tr></thead>
                  <tbody>
                    <tr><td>需求整理</td><td>整理目标、范围和验收标准，不改代码。</td></tr>
                    <tr><td>可行性研究与方案探索</td><td>核实约束，比较备选方案的成本、依赖和风险，给出可行性结论、推荐方案和下一步验证。直接新建时默认使用 Ask · 只读；原型需要写入时，可选用含开发阶段的流水线。</td></tr>
                    <tr><td>功能开发</td><td>实现页面或业务功能。</td></tr>
                    <tr><td>设计还原</td><td>对照设计稿实现或校正界面。</td></tr>
                    <tr><td>接口联调</td><td>接入接口并核对数据和交互状态。</td></tr>
                    <tr><td>移植</td><td>将参考工程的功能适配到当前项目。</td></tr>
                    <tr><td>Bug 修复</td><td>定位并修复已有问题。</td></tr>
                    <tr><td>重构优化</td><td>改善结构、性能或可维护性。</td></tr>
                    <tr><td>测试验收</td><td>按验收条件执行验证并记录结果。</td></tr>
                  </tbody>
                </table>
              </div>
            </section>
            <section className="help-subsection">
              <h3>保存、检查与启动</h3>
              <ul className="help-list">
                <li>「开始任务」立即进入队列；「保存」只登记为待开始，之后在任务详情点「开始任务」。待开始的任务会优先显示在任务记录顶部。</li>
                <li>只有已保存且未开始的任务可以点「编辑任务」修改目标、类型和补充信息；已经执行过的任务会锁定执行器与流水线模板。</li>
                <li>同一或目录重叠的任务会串行排队；不同目录可以并行执行。</li>
                <li>开始任务时会读取最新的项目、迭代和要素配置，并保留手动保存的阶段提示词。资料在保存后有过变化时，任务详情会列出差异，开始前可以先核对。</li>
                <li>点击「开始任务」时，工作台先检查工作目录、阶段执行器和必要的测试配置。发现阻塞时，任务暂不进入队列，界面显示原因及配置入口，当前表单或已保存任务可继续使用。</li>
                <li>要提前核对资料，可展开「启动前检查」并点「检查本次配置」。这里还会展示各阶段模式、授权方式和验收配置，检查适用的 Agent 指引及最多 4 项本地文件或启用了正文读取的在线要素。在线试读只在手动检查时发起。</li>
              </ul>
            </section>
          </div>
        </section>

        <section className="panel help-section" id="help-execution" tabIndex={-1}>
          <div className="panel-header"><div className="icon-heading"><div className="section-icon"><PlayCircle size={20} /></div>
            <div><h2>执行与验收</h2><p>跟进执行状态、处理待办，核对 Agent 收到的资料和交付证据。</p></div></div></div>
          <div className="help-body">
            <section className="help-subsection">
              <h3>执行状态与下一步</h3>
              <p className="help-text">在任务详情顶部和执行轮次列表查看执行状态，措辞与「任务记录」的「最近执行状态」一致。任务执行结束后，可到「任务概览」查看交付和验收结论。</p>
              <div className="help-table-wrap">
                <table className="help-table">
                  <thead><tr><th scope="col">状态</th><th scope="col">含义</th><th scope="col">需要你做什么</th></tr></thead>
                  <tbody>
                    <tr><td>尚未执行</td><td>任务已保存，还没有发起执行。</td><td>开始任务，或继续编辑。</td></tr>
                    <tr><td>排队中</td><td>等待同一或重叠工作目录的上一项执行释放目录。上一项已显示结果时，进程可能还在收尾。</td><td>目录释放后自动开始，也可以停止排队。</td></tr>
                    <tr><td>运行中</td><td>Agent 正在执行当前阶段。</td><td>实时查看输出；点红色「停止」按钮并确认后停止任务。</td></tr>
                    <tr><td>等待回复</td><td>Agent 提出了问题。</td><td>在任务详情回复。</td></tr>
                    <tr><td>等待审批</td><td>Agent 请求执行需要授权的操作。</td><td>批准或拒绝；也可以切换授权模式。</td></tr>
                    <tr><td>等待放行</td><td>阶段已完成，下一阶段设为人工放行。</td><td>核对结果后点「放行下一阶段」。</td></tr>
                    <tr><td>正在停止</td><td>已发出停止请求，等待 Agent 退出。</td><td>无需操作。</td></tr>
                    <tr><td>执行成功</td><td>所有阶段执行成功。验收未通过时会在「任务执行」栏显示提示。</td><td>查看结果，继续修改或归档。</td></tr>
                    <tr><td>执行失败 / 已停止 / 已中断</td><td>当前阶段没有完成。服务重启时，未完成的任务会标记为已中断。</td><td>重试当前阶段，或继续修改。</td></tr>
                  </tbody>
                </table>
              </div>
            </section>
            <section className="help-subsection">
              <h3>执行过程与补充指令</h3>
              <ul className="help-list">
                <li>任务开始执行时自动打开「执行过程」，执行结束时保留当前标签页。从任务记录打开已结束的任务时，默认显示「任务概览」，最后一轮的执行详情默认展开。</li>
                <li>「执行过程」区分 Agent 输出、系统提示、输入和测试结果。相同消息合并在首次出现的位置，以 <code>xN</code> 标记出现次数。末尾的活动提示会显示正在思考、输出或执行，任务暂停等待操作或结束时消失。</li>
                <li>Cursor 提交计划审批时，方案正文会保留在该轮的「执行过程」。审批结束后，仍可展开「Cursor 方案」查看全文。</li>
                <li>在执行面板下方的「引导当前执行」输入区填写指令，点击右侧的「下一轮处理」或最右侧的「追加到当前会话」图标发送。悬停图标可查看提示。输入为空或对应方式不可用时，图标会置灰。当前轮支持追加时，也可以按回车发送到当前轮。发送失败会保留草稿并提示原因。等待人工放行时，使用「下一轮处理」会在当前阶段开启新一轮，完成后重新等待放行。可在「执行过程」查看发送记录。</li>
                <li>当前轮还在执行或等待审批、回复时，提交到下一轮的消息会在输入区上方显示「等待下一轮」。新一轮开始前可以逐条撤销。输入区为空时会恢复原文；已有草稿时，可从「已撤销」记录恢复，两份草稿都会保留。</li>
                <li>提交到下一轮后，任务详情会切到「执行过程」。开启减少动态效果时，执行彩带会静止显示。</li>
                <li>「任务执行」栏显示当前状态、引擎和耗时，也会提示错误、验收失败或受阻原因。悬停长提示可查看全文。</li>
                <li>执行面板标题旁显示会话 ID 的后 8 位。点击可复制完整 ID，切换阶段或尝试会显示对应的 ID。厂商 API 的会话 ID 由 OctoDay 生成。</li>
                <li>Cursor 在任务阶段只返回 <code>resource_exhausted</code> 等可重试的执行错误时，对应阶段和轮次记为失败，任务状态显示「执行失败」，「任务执行」栏显示原始错误。服务启动时也会修正末阶段已有同类错误的历史任务。</li>
                <li>使用模板的任务在左侧显示阶段列表，点击可以切换查看每个阶段的过程、结果和文件变更。</li>
                <li>在「工具与日志」内切换「工具记录」和「原始事件」。工具记录合并同一工具的流式输出、连续思考摘要和最新计划；原始事件保留引擎返回的数据，默认合并连续流式分片，可逐条查看原始载荷。两种视图均支持按分类和关键词筛选。「测试结果」显示退出码、日志和 Agent 解读。</li>
              </ul>
            </section>
            <section className="help-subsection">
              <h3>待我处理与通知</h3>
              <ul className="help-list">
                <li>从顶栏「待我处理」打开全局待办，也可从项目或迭代的最近任务区进入对应范围。顶栏数字为全部待办数，列表显示筛选后的数量。可按项目、迭代和动作筛选；从详情点「返回待我处理」或浏览器返回会保留这些筛选。打开通知后事项继续保留，处理完或归档后移出。逐项续改后待办跟到当前处理任务。</li>
                <li>执行已结束的异常事项可点「标为已处理」，适用于已经通过后续对话或其他途径解决的情况。测试、文件核对和人工验收按具体事项处理，原执行和验收记录仍可查看。可在提示中点「撤销」，也可切到「已处理」点「恢复待办」。新的失败、中断或需要核对的验收会重新进入待办。</li>
                <li>任务仍在等待审批、回复或放行，但已无需继续时，可在待办行点「结束本次执行」并确认。停止后保留已记录的输出，工作目录在进程收尾后释放。</li>
                <li>自动授权只处理工具权限请求。Agent 提问、方案确认和阶段放行仍需人工处理。</li>
                <li>任务等待授权、回复或放行，以及失败、中断或结束时，会出现在顶部铃铛的「任务通知」。OctoDay 标签页在前台时显示站内提醒。切到其他窗口或关闭所有标签页时，只要服务仍在已登录的 Windows、macOS 或 Linux 桌面会话中运行，就会尝试发送系统通知。待处理请求解决后会从通知列表移除。</li>
                <li>顶部铃铛右上角的数字是待处理和未读通知的合计，超过 99 条时显示 99+。点击铃铛可查看所有待处理通知和最近 50 条历史通知。点击弹窗外或按 Escape 可关闭通知列表。</li>
                <li>Windows 通知可点击打开任务。macOS 使用系统通知中心，服务能找到 <code>terminal-notifier</code> 时可点击打开任务。Linux 需要 <code>notify-send</code> 和正在运行的桌面通知服务，支持通知操作的桌面会显示「打开任务」。系统通知受桌面通知设置影响，也可在 OctoDay 的铃铛中回看。</li>
              </ul>
            </section>
            <section className="help-subsection">
              <h3>任务上下文与资料明细</h3>
              <ul className="help-list">
                <li>任务开始前，可以在「任务上下文」查看当前阶段的提示词和「本阶段预计使用的资料」。预览先给在线资料入口，执行时才会按配置尝试读取。修改后的自定义正文会替代自动组装部分，点「恢复自动生成」可以还原；验收清单和适用的阶段结果仍会附加。</li>
                <li>执行后，在所选阶段和尝试的「本次提交的资料明细」查看尝试开始时哪些资料发给了 Agent、是怎么发的。Agent 后续有没有打开查看，不在这里记录。有差异时，优先展示变化项，每项下方标明「原预计」。展开「与预计一致的资料」可以查看其余条目。点击「打开资料」可在当前权限范围内查看详情。更早的尝试可在「本次发送给 Agent 的提示词」查看已有的正文。
                  <ul className="help-list">
                    <li>「{promptContextLabels.included}」表示提示词带了这份资料的正文。「{promptContextLabels.excerpt}」表示提示词只带了节选。</li>
                    <li>「{promptContextLabels.reference}」表示提示词里给了打开资料的入口。「{promptContextLabels['on-demand']}」表示 Agent 可以在需要时从可用的资料索引或工具查阅。</li>
                    <li>「{promptContextLabels.inherited}」表示这次继续原会话，沿用原会话里的资料，无需重发。</li>
                    <li>「{promptContextLabels.excluded}」表示资料被本阶段范围或发送权限排除。「{promptContextLabels.unavailable}」表示 OctoDay 没有读到正文。</li>
                    <li>「{promptContextLabels.omitted}」表示系统没有自动把这份资料加进提示词。「{promptContextLabels.removed}」表示提示词已提醒 Agent，先前可用的资料现在已移除或无法使用。</li>
                    <li>预览里的「{promptContextLabels.pending}」表示要等执行时才能确认，例如上一阶段结果是否会随提示词附上。</li>
                  </ul>
                </li>
              </ul>
            </section>
            <section className="help-subsection">
              <h3>文件、测试与逐项验收</h3>
              <ul className="help-list">
                <li>要看改了哪些文件，选「文件变更」。要核对命令、日志和退出码，选「测试结果」。有多次尝试时，先切到要核对的阶段和尝试。</li>
                <li>在「任务概览 → 变更与验证」查看最近的执行产出和逐阶段验收。阶段会显示通过、未通过、受阻、需人工核对或尚未执行。点击「查看验收证据」可打开对应阶段的测试结果或文件记录。文件核对失败时会说明执行前后哪个环节遇到上限、超时或读取问题。</li>
                <li>任务执行完成后，在「本轮逐项验收」可标记通过、未通过或待确认，附备注、验收截图，并关联某次尝试的具体文件差异或测试结果。从「续改此项」发起的任务会带入该项要求、备注和关联证据的摘要。可选择随新任务发送截图。续改完成后在当前续改轮复验，原任务保留当时结论。</li>
                <li>在「任务概览 → 任务链交付」查看每项当前结论，从原任务也可以打开复验轮次、关联测试、文件或截图。任务记录在「最近执行状态」下显示交付摘要。定向续改结束后仍需人工复验，测试或文件验证受阻会单独显示。</li>
                <li>本机 Agent 和测试阶段会比较尝试前后的工作区。Git 工作区检查已跟踪文件和未忽略的新文件，最多 32,000 个候选路径，单次读取最多 2 GiB，并可复用未变化文件的摘要。其他工作区最多检查 4,000 个文件和 512 MiB。二进制、受保护或过大的文件可能只有变更记录。</li>
              </ul>
            </section>
          </div>
        </section>

        <section className="panel help-section" id="help-continuations" tabIndex={-1}>
          <div className="panel-header"><div className="icon-heading"><div className="section-icon"><GitBranch size={20} /></div>
            <div><h2>任务记录、续改与归档</h2><p>找回历史任务，选择续改、重试、交接或归档。</p></div></div></div>
          <div className="help-body">
            <section className="help-subsection">
              <h3>任务记录与筛选</h3>
              <ul className="help-list">
                <li>任务记录按会话归并，同一个任务的多轮续改只占一行。点击未归档的任务行可进入最新一轮，行尾可单独归档。项目页和迭代页的「最近任务」也可以点击整个条目。</li>
                <li>「任务状态」来自排期，文字前使用与月历一致的状态图标。迭代任务继承所属迭代的排期状态，项目直属任务使用自身在月历中的排期状态。直属任务只设了交付日期时，沿用月历的默认规则。没有对应排期时显示「未排期」。项目页和迭代页的「最近任务」也使用同样的图标。</li>
                <li>「最近执行状态」显示当前范围内最新一轮的执行进度或结果，例如排队中、执行成功或执行失败。任务详情顶部的状态和「任务概览」的轮次列表使用同一套措辞。「筛选最近执行状态」按这一轮筛选。比如某轮执行成功后，所属迭代仍可处于进行中。</li>
                <li>点击「最近任务」右侧的「更多」可打开任务记录。项目页会筛选当前项目的所有迭代和项目直属任务，迭代页会进一步筛选当前迭代。</li>
                <li>「未归档」和「已归档」分别查看两份列表。首次打开任务记录显示所有未归档任务；全局列表会记住手动设置的筛选与查看方式，点「重置筛选」可回到入口默认范围。「待我处理」的筛选独立保存于当前地址。从项目或迭代进入时，回到「全部记录」会继续沿用原入口的范围。</li>
                <li>关键词可匹配会话中的任意一轮，列表仍显示当前范围内最新一轮的执行状态。也可按项目或迭代筛选。</li>
              </ul>
            </section>
            <section className="help-subsection">
              <h3>查看任务详情与各轮结果</h3>
              <ul className="help-list">
                <li>顶部面包屑除最后一级外都可以点击，能回到工作区、当前页面、项目或迭代；任务标题后的项目和迭代也可以点回对应页面。任务详情页不再单独提供返回按钮。</li>
                <li>点击任务详情顶部的名称即可修改，按回车或点击别处会自动保存，按 Esc 可以取消。名称会同步到任务记录；有续改时修改的是整个会话的名称。请先恢复已归档的任务、项目或迭代。</li>
                <li>每轮的目标和结果在标题行下方展开。点击标题行右侧的「显示详情」或「收起详情」，也可以点击该行的空白处或时间状态。通过来源链接打开的轮次会高亮，有分支时可在顶部切换。</li>
                <li>任务概览先显示轮次列表和验收结果，展开一轮时读取它的完整目标和结果，默认展开最新一轮。「执行过程」及「工具与日志」内的两个视图按当前轮次或尝试读取记录。同一尝试有多轮时，点击「整个尝试」查看全部记录，再点一次回到当前轮次。「文件变更」和「测试结果」按尝试展示。连接中断后从已收到的记录继续读。</li>
                <li>任务顶部按当前状态提供开始、编辑、查看待处理请求、去回复、停止、续改或重试。等待放行时，在对应提示卡确认下一阶段。「任务执行」的「更多操作」以下拉菜单展示临时授权、原生应用交接、导出和经验提炼。点击菜单外或按 <kbd>Esc</kbd> 可关闭。</li>
              </ul>
            </section>
            <section className="help-subsection">
              <h3>继续修改或开启新会话</h3>
              <ul className="help-list">
                <li>任务完成后需要补充新要求时，点「继续修改」。希望保留此前的对话和决定时，选「继续当前会话」；希望独立开展下一轮工作，或无法接回原会话时，选「用交接摘要开启新会话」。续改沿用原任务的项目和迭代。</li>
                <li>在「继续修改」中，按 <kbd>Ctrl+Enter</kbd> 继续当前会话，按 <kbd>Ctrl+Shift+Enter</kbd> 用交接摘要开启新会话。快捷键仅在对应操作可用时生效。按 <kbd>Esc</kbd> 可取消当前弹窗，叠开的弹窗会先关闭最上层。</li>
                <li>可以续接本机 Agent 时，弹窗底部显示当前会话最近上报的上下文用量，例如 85K / 100K tokens。达到窗口容量的 85% 时，会提示用交接摘要开启新会话，仍可手动续接。没有用量上报时会按已有历史记录粗略折算，窗口容量未知时只显示 token 数。</li>
                <li>Ask 或计划模式生成的预览稿可以在原任务的轮次详情中回看。交接新会话会带入来源任务保存的只读产出，长稿在提示词中显示节选，Agent 可通过资料入口读取完整正文。</li>
                <li>要把只读预览稿写入项目，在原任务点「继续修改」，填写写入要求或目标路径，勾选「允许写入工作区」，再点「开启写入会话」。继续当前会话会沿用原来的运行模式。厂商 API 读取原稿时也遵守项目和任务的资料发送设置。</li>
              </ul>
            </section>
            <section className="help-subsection">
              <h3>失败重试与中断恢复</h3>
              <ul className="help-list">
                <li>失败或停止后可点「重试任务」，流水线任务点「重试当前阶段」。在弹窗选择资料和提示词版本，再点「确认重试」。默认使用最新项目、迭代和要素，并沿用原提示词模板。有可用交接摘要时，弹窗也提供用交接开启新会话。</li>
                <li>任务中断后，在「恢复中断任务」查看中断阶段，点击文件变更或测试退出码可打开证据，展开补充消息可查看内容。点卡片顶部的「继续此任务」，可尝试续接本机会话，或用现场摘要开启新会话。恢复默认手动授权。补充消息可以复制或加入任务目标，已开始发送的消息可在核对原会话后补发。任务顶部的重试会重新执行当前阶段，确认前请先核对工作区已有改动。</li>
                <li>续改在接入原会话前失败时，可在失败任务详情顶部点击「用交接摘要开启新会话」。这会在当前任务下增加一次尝试，沿用已填写的目标和附件，并带入来源任务的交接摘要与可共享的只读产出。</li>
                <li>「设置 → 默认偏好 → 会话响应等待时间（秒）」用于本机任务创建、恢复或分支会话，默认 60 秒。保存后，从下一次连接开始生效。任务详情的「执行过程」会显示请求、耗时和结果，恢复 ACP 会话时还会显示历史回放更新的数量和最后到达时间。</li>
                <li>等待本机 Agent 会话响应时，任务详情的执行状态旁会显示带有重置图标的倒计时按钮，例如「03s后超时」。点击整个倒计时按钮会从该次请求使用的等待时长重新倒计时，原请求继续等待。请求响应、超时或停止时，倒计时会结束。</li>
              </ul>
            </section>
            <section className="help-subsection">
              <h3>交给其他 Agent 或桌面端</h3>
              <ul className="help-list">
                <li>已结束的本地 Codex 会话可在桌面端打开。其他引擎可通过「复制上下文」把目标和资料交给原生应用。</li>
                <li>需要把现场交给另一位 Agent 时，在任务详情点「导出交接」，可复制或下载 Markdown。对方应在对应项目工作区打开交接文档。</li>
              </ul>
            </section>
            <section className="help-subsection">
              <h3>归档与恢复</h3>
              <p className="help-text">任务、迭代和项目都可以归档。归档只是冻结，不删除任何内容，恢复后回到归档前的状态。</p>
              <div className="help-table-wrap">
                <table className="help-table help-table--sharing">
                  <thead><tr><th scope="col">层级</th><th scope="col">入口</th><th scope="col">归档前提</th><th scope="col">归档后不能</th></tr></thead>
                  <tbody>
                    <tr><td>任务</td><td>「任务记录」列表行尾的「归档」</td><td>执行已结束且发起过执行；从未开始的任务不能归档</td><td>查看正文、开始、重试、续改或编辑。列表里只保留标题、状态和时间</td></tr>
                    <tr><td>迭代</td><td>迭代详情「归档迭代」</td><td>迭代内没有排队、执行中或正在收尾的任务</td><td>迭代下的任务退出日常视图，恢复迭代后可继续操作</td></tr>
                    <tr><td>项目</td><td>项目详情「归档项目」</td><td>项目内没有排队、执行中或正在收尾的任务</td><td>项目下的任务和迭代退出日常视图，项目和项目配置转为只读</td></tr>
                  </tbody>
                </table>
              </div>
              <ul className="help-list">
                <li>有续改记录的任务按整个会话归档和恢复。会话中的任务均满足归档条件后，可在「任务记录」归档。</li>
                <li>恢复顺序是从外到内：先恢复项目，才能恢复或激活它下面的迭代。</li>
                <li>在「任务记录 → 已归档」查看归档来源。标为「随项目归档」或「随迭代归档」的任务可以查看历史，请通过行尾链接前往恢复上级。恢复上级后，先前单独归档的记录仍留在「已归档」。关联排期会随所属对象的可用状态在月历中隐藏或重新显示。</li>
                <li>只有单独归档的会话可在任务记录中单独或批量删除。删除会永久移除该会话的续改、日志、附件和项目任务排期。项目目录、工作区文件和迭代排期会保留。</li>
                <li>批量删除时，勾选多条归档会话，或用表头复选框全选本页，再点「删除所选」确认一次。翻页会保留勾选，更改筛选会清空勾选。选中的会话归档状态有变化时，整批会停止删除。</li>
              </ul>
            </section>
          </div>
        </section>

        <section className="panel help-section" id="help-plans" tabIndex={-1}>
          <div className="panel-header"><div className="icon-heading"><div className="section-icon"><CalendarRange size={20} /></div>
            <div><h2>月历与任务总结</h2><p>排期集中在月历维护，发布与验收进展可导出为任务总结。</p></div></div></div>
          <div className="help-body">
            <section className="help-subsection">
              <h3>创建与编辑排期</h3>
              <ul className="help-list">
                <li>设置迭代排期或填写项目直属任务的交付日期后，月历会显示关联计划。过去的日期也可以新建、补录、编辑或拖动排期，交付或结束日期需在开始日期当天或之后。关联计划的修改会写回原对象。要移除迭代排期，请在迭代编辑中操作。</li>
                <li>点击「添加计划项」、点击月历空白日期或拖选日期范围，可新建计划。默认「独立计划」。也可在「计划来源」选择「关联已有项目任务」或「关联已有迭代」，再按项目选择尚未排期的直属任务或迭代。保存会把日期、状态和备注写入原对象，月历只显示一条关联计划。已有计划可在月历打开后编辑，也可在「任务概览」调整项目直属任务的日期，或在迭代编辑中调整迭代排期。保存排期不会触发 Agent 执行。</li>
                <li>月历的迭代关联任务弹窗在标题下显示迭代排期状态。「最近关联任务」右侧显示每项任务的最近执行状态，点击任意一行可打开该次执行。</li>
                <li>任务、迭代和手动计划都提供交付快捷操作。「当日」为今天，「明日」为明天，「本周」为本周五，「一周」为从明天起数第 5 个工作日，周六和周日跳过。快捷日期早于已填写的开始日期时不可选。</li>
                <li>同一天开始的计划可上下拖动，混合排列手动计划和关联计划。横向拖动调整起止日期，关联计划的日期会写回来源。</li>
              </ul>
            </section>
            <section className="help-subsection">
              <h3>状态、逾期与延期</h3>
              <ul className="help-list">
                <li>任务排期默认随当前交付状态更新，也可在月历单独调整计划状态。手动完成排期只更新计划，任务的执行、验收和总结仍以实际记录为准。</li>
                <li>进行中的计划在结束日期早于今天时自动显示为红色「已逾期」，并显示静止的警示图标。未开始计划即使结束日期已过，仍按未开始显示。</li>
                <li>右键计划项（或聚焦后按 Shift+F10）打开快捷菜单。手动计划可删除。关联任务或迭代的计划在月历禁用「删除」，可分别从「任务概览」或「编辑迭代」移除排期。</li>
              </ul>
              <div className="help-table-wrap">
                <table className="help-table">
                  <thead><tr><th>状态</th><th>开始</th><th>完成</th><th>延期到今天</th><th>删除手动计划</th></tr></thead>
                  <tbody>
                    <tr><td>未开始</td><td>可用，开始日期改为今天</td><td>不可用</td><td>不显示</td><td>可用</td></tr>
                    <tr><td>进行中</td><td>不可用</td><td>可用</td><td>仅在已逾期时显示</td><td>可用</td></tr>
                    <tr><td>已完成</td><td>不可用</td><td>不可用</td><td>不显示</td><td>可用</td></tr>
                    <tr><td>进行中 · 已逾期</td><td>不可用</td><td>可用</td><td>可用，结束日期改为今天</td><td>可用</td></tr>
                  </tbody>
                </table>
              </div>
              <ul className="help-list">
                <li>「开始」只对未开始的计划开放；执行时把开始日期改为今天，如果结束日期已过则同时改为今天，并转为进行中。</li>
                <li>「延期到今天」只对已逾期的进行中计划出现。确认时可选填延期说明；结束日期改为今天，开始日期保持不变。说明保存在计划上，可在编辑窗口查看或修改；留空提交会保留原说明。</li>
                <li>「完成」只对进行中的计划可用。未开始的计划可以先开始。</li>
              </ul>
            </section>
            <section className="help-subsection">
              <h3>月历浏览与日期标记</h3>
              <ul className="help-list">
                <li>通过上月、下月、月份选择器或「本月」浏览月历。滚轮默认滚动页面。需要滚轮换月时，打开「月历设置」，选择正常或反向换月。选择自动保存在当前浏览器，已启用反向滚轮的旧设置会沿用。</li>
                <li>切换月份和保存变更后，月历会一起刷新可见范围内的计划、同日顺序与日期标记。拖动排序会调整参与排序的条目，同日其他条目的相对顺序保留。</li>
                <li>顶部汇总三类计划的待交付、进行中和逾期数量。逾期指结束日期已过的进行中计划，也是进行中数量的一部分。点击统计可打开计划页。</li>
                <li>日期上可以添加标记（例如休假、学习日），标记支持颜色、样式和备注；背景色样式会自动选择黑色或白色文字以保证对比度。</li>
              </ul>
            </section>
            <section className="help-subsection">
              <h3>导出任务总结</h3>
              <ul className="help-list">
                <li>点月历页「导出任务总结」，可选本周截至今天、上周、当前查看月份或自定义日期，也可按项目或迭代筛选。迭代任务使用所属迭代排期，项目直属任务使用开始至交付的日期范围。当前排期与统计区间有重叠即纳入候选，只有交付日期的任务按当天计算。移除排期后，重新生成的总结会排除该任务原有的排期。同一会话合并汇总，状态与验收以报告截止日为准，「已完成事项」展示当期有变化的任务。</li>
                <li>生成预览后默认下载 Excel（.xlsx），包含任务总结、迭代排期和任务明细。展开「高级选项」可上传带占位符的 Excel 或 Markdown 模板，或选择总结执行器并填写提示词。选择执行器后，生成摘要会发送任务名称、状态和验收结果；生成失败时仍可下载按记录填充的版本。收起高级选项会保留已选配置。</li>
              </ul>
            </section>
          </div>
        </section>

        <section className="panel help-section" id="help-engines" tabIndex={-1}>
          <div className="panel-header"><div className="icon-heading"><div className="section-icon"><Cable size={20} /></div>
            <div><h2>引擎与 API</h2><p>检查本机 CLI 连接，或为任务和提示词优化配置厂商 API。</p></div></div></div>
          <div className="help-body">
            <section className="help-subsection">
              <h3>本机 CLI</h3>
              <p className="help-text">页面会短暂复用最近一次 CLI 路径检查结果。刚安装或移动 CLI 后，点击「检查连接」会立即重新查找，并检查协议和认证状态。安装在自定义位置时，可以手动填写可执行文件路径。</p>
              <div className="help-table-wrap">
                <table className="help-table">
                  <thead><tr><th scope="col">引擎</th><th scope="col">检查登录的命令</th></tr></thead>
                  <tbody>
                    <tr><td>Cursor</td><td><code>agent login</code>，<code>agent status</code> 查看状态</td></tr>
                    <tr><td>Codex</td><td><code>codex login</code>，<code>codex login status</code> 查看状态。使用 Codex 自带的 App Server</td></tr>
                    <tr><td>Claude Code</td><td>需要安装 Claude Agent ACP 适配器，并用它对应的 CLI 执行 <code>claude auth login</code></td></tr>
                    <tr><td>GitHub Copilot</td><td>需要支持 ACP 的 Copilot CLI，执行 <code>copilot login</code></td></tr>
                    <tr><td>OpenCode</td><td><code>opencode auth login</code>，连接模型供应商并配置可用模型</td></tr>
                    <tr><td>Antigravity</td><td>单独安装 Google Antigravity CLI 1.5.0 或更新版本。需要登录时执行 <code>agy acp --login</code>，然后在「引擎」点击「检查连接」，通过后可在新任务中选择 Antigravity</td></tr>
                  </tbody>
                </table>
              </div>
              <ul className="help-list">
                <li><strong>模型</strong>。留空沿用 CLI 自身的设置。</li>
                <li><strong>运行模式</strong>。Agent · 开发会实际修改代码；Plan · 规划只产出计划；Ask · 只读用于分析问答。模板的每个阶段可以单独覆盖。</li>
                <li>Antigravity 的开发模式使用 CLI 的 <code>default</code> 模式，规划使用 <code>plan</code>。问答优先使用引擎声明的只读模式，缺少时使用 <code>plan</code>。</li>
                <li><strong>授权模式</strong>。手动确认、自动允许本次操作、自动拒绝。适用时，任务执行中可在「任务执行 → 更多操作」临时切换。</li>
                <li>自动派发优先选择已连接且认证就绪的引擎；手动指定的引擎始终优先。</li>
              </ul>
            </section>
            <section className="help-subsection">
              <h3>厂商 API</h3>
              <ul className="help-list">
                <li>厂商 API 保存模型、用途和加密的 API Key；每行提供编辑、检查连接和删除入口。用途决定它可以用于任务执行、提示词优化，或两者。</li>
                <li>在「引擎与 API」新增或编辑厂商 API 时，可单独设置每次尝试的轮次上限、累计 token 预算、单轮输入字符数和单轮输出 token 数。各项默认留空，表示不限。厂商和模型仍有自身限制。每次开始或重试会读取该 API 的最新配置。任务详情的「API 用量与执行限制」会显示用量和本次尝试使用的配置。</li>
                <li>每次向厂商发送模型请求计一轮，工具请求重发也计入。累计 token 预算按厂商上报的输入和输出用量，在下一轮发出前检查。文件工具支持 2 MB 以内的文本文件，每次读取 16 KB，整文件写入 40 KB，单次补丁 8 KB。</li>
                <li>DeepSeek 返回 DSML 工具请求时，OctoDay 先校验整批请求，再按顺序执行并把结果交给模型。遇到无法识别的请求、未知工具或无效参数时，工作台会请模型重新发送一次，仍未收到有效请求时显示任务失败及原因。</li>
                <li>项目上的「允许厂商 API 访问项目工作区」控制 API 能否读写工作目录。每个要素可以单独设置「厂商 API 传送方式」：按来源自动处理、仅按需读取，或排除敏感要素。</li>
                <li>资料发送范围控制系统如何选取要素。手动填写的任务目标和自定义提示词正文会随请求发送，提交前请核对其中的敏感内容。</li>
                <li>删除的 API 如果正在被提示词优化使用，会自动关闭提示词优化并清空执行器。</li>
              </ul>
            </section>
          </div>
        </section>

        <section className="panel help-section" id="help-templates" tabIndex={-1}>
          <div className="panel-header"><div className="icon-heading"><div className="section-icon"><GitFork size={20} /></div>
            <div><h2>流水线模板</h2><p>按顺序组织分析、实施、测试与人工放行。</p></div></div></div>
          <div className="help-body">
            <section className="help-subsection">
              <h3>选择或编辑模板</h3>
              <ul className="help-list">
                <li>不选模板时，任务由 Agent 直接执行，适合明确的单点修改。希望先分析再开发、开发后跑测试，或者需要在中间人工把关时，使用模板。</li>
                <li>在新建任务的「执行设置 → 流水线模板」中选择。可以在「流水线模板」页编辑内置模板或点击「新建模板」。</li>
                <li>一个模板包含 1 到 25 个阶段，按从上到下的顺序执行。</li>
              </ul>
              <div className="help-table-wrap"><table className="help-table">
                <thead><tr><th>内置模板</th><th>默认流程与交付</th></tr></thead>
                <tbody>
                  <tr><td>前端交付</td><td>只读核对范围与验收条件，人工放行后开发，再执行阶段或项目中配置的测试命令。</td></tr>
                  <tr><td>需求整理</td><td>只读梳理需求和证据，再用开发模式在任务工作区写入 Markdown Agent 开发文档。</td></tr>
                  <tr><td>Issue 概览</td><td>只读收集和去重，按影响与证据给出分级和处理顺序。</td></tr>
                  <tr><td>Issue 修复</td><td>只读定位与复现，再用开发模式修复并做回归验证。</td></tr>
                  <tr><td>问题分析</td><td>只读建立证据链，给出根因判断、修复建议和验证清单。</td></tr>
                  <tr><td>实施计划</td><td>只读核对现状与依赖，再用规划模式给出实施、验收和回滚步骤。</td></tr>
                </tbody>
              </table></div>
            </section>
            <section className="help-subsection">
              <h3>设置执行阶段</h3>
              <ul className="help-list">
                <li><strong>类型</strong>。「Agent」阶段由执行器完成一段工作；「测试命令」阶段只运行命令并记录结果。</li>
                <li><strong>执行器和运行模式</strong>。执行器可沿用派发设置，也可按阶段指定。运行模式可沿用执行器设置，或明确选用 Agent · 开发、Plan · 规划、Ask · 只读。需要写入文档或代码时选开发模式。</li>
                <li><strong>子 Agent</strong>。可勾选「本机引擎支持时，按需委派子 Agent」。内置模板在适合拆分的调查和实现阶段默认勾选。当前引擎需要提供委派能力，主 Agent 负责核对和整合；引擎不支持时由主 Agent 直接完成，厂商 API 阶段也由单个执行器完成。</li>
                <li><strong>阶段提示词</strong>。写给这个阶段的额外要求，会和项目背景、要素一并交给 Agent。</li>
                <li><strong>要素范围</strong>。默认使用任务所属项目和迭代的全部要素，也可以只勾选本阶段需要的几项。</li>
                <li><strong>阶段验收</strong>。手动验收、验证文件改动或运行测试命令。运行测试时可以单独配置命令，留空则使用项目的测试命令。</li>
                <li><strong>解读测试日志</strong>。测试命令阶段可以勾选「由 Agent 以只读模式解读测试日志」，把日志交给 Agent 总结。</li>
                <li><strong>进入下一阶段</strong>。「成功后自动继续」或「等待人工放行」。人工放行的阶段完成后，任务进入「等待放行」，核对结果后再继续。</li>
              </ul>
              <p className="help-text">上一阶段的结果和交接摘要会自动带入下一阶段，不需要重复描述背景。</p>
            </section>
          </div>
        </section>

        <section className="panel help-section" id="help-optimizer" tabIndex={-1}>
          <div className="panel-header"><div className="icon-heading"><div className="section-icon"><Sparkles size={20} /></div>
            <div><h2>提示词与优化</h2><p>管理任务与阶段提示词，决定何时优化、试用或设为默认。</p></div></div></div>
          <div className="help-body">
            <section className="help-subsection">
              <h3>编辑与恢复模板</h3>
              <ul className="help-list">
                <li>在「设置 → 提示词」选择范围和模板。下方的「当前模板预览」可以收起，展开时显示该范围当前使用的正文和来源。点「编辑提示词」可补充要求，标有「自动填入」的内容会换成当次任务资料。</li>
                <li>项目专用设置优先于全局默认。全局未设置时使用系统默认。「使用以前的版本」可载入旧正文，也可以恢复默认设置。月历工作总结使用全局提示词。</li>
                <li>在侧栏的「流水线模板」中编辑模板，修改对应阶段的「阶段提示词」。</li>
              </ul>
            </section>
            <section className="help-subsection">
              <h3>从任务结果继续改进</h3>
              <ul className="help-list">
                <li>任务开始时确定模板版本。开始后，后续阶段沿用这组版本。重试时可独立勾选「使用最新提示词模板」。任务开始前手动保存的阶段正文有优先权。</li>
                <li>在「任务上下文」选择阶段和尝试，可回看实际发送的正文与厂商 API 系统指令。点「改进任务正文」等入口打开该次使用的模板，预览草稿后设为项目或全局默认。已有历史记录仍可查看发送正文。</li>
                <li>点「试用并重试一次」会立即开始重试，草稿只用于这次尝试。开启提示词优化后，可在「让 AI 帮我改」里填写反馈并引用输出片段。生成建议时，正文、反馈和已填写的示例会发送给选定的执行器。用建议替换草稿后，可以保存为默认或试用一次。</li>
              </ul>
            </section>
            <section className="help-subsection">
              <h3>开启提示词优化</h3>
              <ul className="help-list">
                <li>在「设置 → 提示词优化」选择执行器并开启。执行器可以是本机 CLI 或厂商 API；厂商 API 的模型和密钥在「引擎与 API」中管理。</li>
                <li>删除正在使用的 API 会自动关闭提示词优化，需要重新选择执行器并开启。</li>
              </ul>
            </section>
            <section className="help-subsection">
              <h3>优化任务目标和单次提示词</h3>
              <ul className="help-list">
                <li><strong>优化任务目标</strong>。新建或编辑任务时，点目标输入框下方的「优化任务目标」。只会发送任务目标和任务类型，不会附带项目资料或要素内容。</li>
                <li><strong>优化阶段提示词</strong>。任务开始前，在「任务上下文」的提示词编辑器里点「优化提示词」。这里会把当前提示词正文发给执行器，可能包含项目背景和要素，请先确认执行器可以接触这些内容。</li>
                <li>两处都先生成建议，点「应用优化结果」或「应用优化建议」后才替换原文，不应用则维持不变。单次最多 12000 字符。</li>
              </ul>
            </section>
          </div>
        </section>

        <section className="panel help-section" id="help-experience" tabIndex={-1}>
          <div className="panel-header"><div className="icon-heading"><div className="section-icon"><Lightbulb size={20} /></div>
            <div><h2>经验与学习</h2><p>把可复用的做法从任务结果中提炼出来，确认后用于后续任务。</p></div></div></div>
          <div className="help-body">
            <section className="help-subsection">
              <h3>提炼与审核经验</h3>
              <ul className="help-list">
                <li>在符合条件的已结束任务中，打开「任务执行 → 更多操作 → 提炼经验」。可选当前会话的任一已结束轮次，包括同会话续改的轮次。「整个任务」仅包含当前这次提交。可以手动填写或让执行器生成建议，再调整适用范围并提交。</li>
                <li>生成建议会结合所选轮次的 Agent 过程消息和最终总结，找出有实际结果支持的备选做法。使用云端模型时，生成前需允许发送裁剪后的记录。本机 CLI 调用云端模型和直连厂商 API 使用相同的资料共享规则。</li>
                <li>经验正文描述一类问题的触发条件、处理动作和验证方法。具体活动名称、入口和页面留在来源记录里。</li>
                <li>编辑或提炼经验时，「适用任务类型」可选「所有任务类型」或某个预设类型。需要匹配自定义任务时，选「自定义类型」并填写任务使用的类型名称。</li>
                <li>侧栏「经验与学习」集中管理项目、迭代和跨项目经验。存在待确认经验时，菜单项文字旁显示「+N」数字标识，N 为全部待确认经验数量，审核或忽略后自动更新。可查看来源、编辑、忽略或停用。待确认、已忽略和已停用的经验可直接在列表点「删除经验」。已启用的经验要先停用。历史任务保留当时使用的内容。</li>
              </ul>
            </section>
            <section className="help-subsection">
              <h3>配置与运行自动总结</h3>
              <ul className="help-list">
                <li>点「配置自动总结」，选择默认 Agent 或 API 后，可以点右侧「检测」。检测与「引擎与 API」使用同一套检查，本机 Agent 使用默认的工作台目录检查连接和认证，厂商 API 检查模型响应。默认回看 30 天、每 24 小时扫描一次。关闭自动总结后，已启用经验继续生效。</li>
                <li>保存可用的默认执行器和扫描范围后，可以点「配置自动总结」旁的「执行」，立即扫描一批新增任务。执行与自动总结共用配置和扫描进度。自动总结关闭时也可执行，任务或扫描进行中时按钮不可用。</li>
                <li>扫描结果格式异常时会自动重试一次。若仍无法读取结果，检查默认执行器或更换模型后再执行。</li>
                <li>OctoDay 有空闲时分批处理新增的已结束任务。不同会话的用户纠正可以互相佐证。规则明确且无已识别的指引冲突时，项目内经验可以自动启用。跨项目建议和需要判断的经验在「待确认」中审核。</li>
                <li>自动扫描和任务内提炼共用 Agent 过程消息、总结和凭据过滤规则。单次结果和 Agent 自报的验证可生成待确认经验，彼此独立的证据才能支持自动启用。每个项目已有的云端扫描授权也适用于使用过普通经验的历史任务。发送前会过滤疑似凭据，明确仅本地或受限的资料及其相关 Agent 消息仅用于本地推理。</li>
              </ul>
            </section>
            <section className="help-subsection">
              <h3>经验如何进入任务与共享</h3>
              <ul className="help-list">
                <li>本机 Agent 启动阶段时按适用范围和反馈挑选经验，使用提示词总字数和条数预算。「任务上下文」保留本次使用的版本，可反馈「有帮助」或「不适用」。反馈优先影响当前项目与任务类型。自定义提示词仍按保存的正文执行。</li>
                <li>新旧引擎默认按「云端推理或去向未知」处理。确认引擎的模型和工具都在本机处理数据时，可在「引擎与 API」编辑引擎，将「经验提炼的推理去向」设为「本地推理」。这个设置决定 OctoDay 为经验提炼和扫描准备哪些资料。</li>
                <li>经验随工作台本机 Agent 的任务上下文使用。厂商 API 阶段和共享工作区读取任务时会省略相关交接内容；手动导出交接 Markdown 时可选择包含相关执行产出。</li>
              </ul>
            </section>
          </div>
        </section>

        <section className="panel help-section" id="help-sharing" tabIndex={-1}>
          <div className="panel-header"><div className="icon-heading"><div className="section-icon"><Network size={20} /></div>
            <div><h2>共享上下文</h2><p>通过 MCP 让外部 GUI 读取当前工作区的资料，并接续相关任务。</p></div></div></div>
          <div className="help-body">
            <section className="help-subsection">
              <h3>接入外部 GUI</h3>
              <ol className="help-steps">
                <li><div><strong>登记项目并保持 OctoDay 服务运行</strong><p>新项目登记时可选择「自动接入 Cursor 和 Claude Code」，默认关闭，也可在「共享上下文」开启。启用后，OctoDay 会为项目和符合条件的 Git worktree 检查配置，只合并自己的连接和钩子。连接密钥保存在本机。已有项目沿用当前设置。</p></div></li>
                <li><div><strong>查看项目级配置状态</strong><p>在「项目 → 共享上下文」选择对应的工作区。Cursor 使用 <code>.cursor/mcp.json</code> 和 <code>.cursor/hooks.json</code>。Claude Code 使用 <code>.mcp.json</code> 和 <code>.claude/settings.local.json</code>。</p></div></li>
                <li><div><strong>打开对应工作区并启用连接</strong><p>在 GUI 中打开相同目录，首次按客户端提示信任工作区或启用 OctoDay 连接。会话钩子会读取背景简报和要素索引。</p></div></li>
              </ol>
              <p className="help-text">其他支持 MCP 的本机客户端可以在「共享上下文」点「生成 MCP 配置」，将内容合并到客户端的用户级配置，再按提示启用。界面同时提供项目指令，可引导 Agent 在新任务开始时读取最新资料。</p>
            </section>
            <section className="help-subsection">
              <h3>手动接入 Codex</h3>
              <p className="help-text">Codex 需要手动注册 MCP，打开工作区时暂不会自动加载 OctoDay 简报。OctoDay 内置的 Codex 执行器用于派发任务，外部 Codex 要读取共享资料需单独配置。</p>
              <ol className="help-steps">
                <li><div><strong>生成工作区连接</strong><p>在 OctoDay 的「项目 → 共享上下文」选择工作区和共享迭代，点「生成 MCP 配置」。复制生成的完整 <code>url</code> 和 <code>Authorization</code> 请求头值。</p></div></li>
                <li><div><strong>写入 Codex 配置</strong><p>在本机 <code>~/.codex/config.toml</code> 加入 Streamable HTTP 服务配置，替换示例中的两处占位内容。多个项目可各用一个服务名。</p></div></li>
              </ol>
              <pre className="console"><code>{`[mcp_servers.octoday]
url = "替换为生成的完整 URL"
http_headers = { Authorization = "替换为完整的 Bearer 请求头值" }`}</code></pre>
              <p className="help-text">受信任项目也可用项目级 <code>.codex/config.toml</code>。采用项目级配置时，将示例里的 <code>http_headers</code> 换成 <code>bearer_token_env_var</code>，值填写 Codex 能读取的本机环境变量名。该变量只保存密钥，省略 <code>Bearer</code> 前缀。</p>
              <p className="help-text">重新打开 Codex 的对应工作区，在会话中用 <code>/mcp</code> 检查连接。接入后可让 Codex 读取当前工作区的项目、迭代和要素，也可以请它查找并继续 OctoDay 中的任务。{' '}<a href="https://learn.chatgpt.com/docs/extend/mcp?surface=cli#connect-codex-to-an-mcp-server" target="_blank" rel="noreferrer">Codex MCP 配置文档</a></p>
              <p className="help-text">MCP 的任务列表和任务详情会分别给出执行状态与交付摘要，包括人工待验数量、需核对的阶段和工作台任务链接。结果限于当前共享工作区及迭代。修复任务执行结束后，仍需在工作台复验。</p>
            </section>
            <section className="help-subsection">
              <h3>为工作区选择共享迭代</h3>
              <p className="help-text">在「共享上下文」选择「工作区」和「共享迭代」，点「保存工作区设置」。这个工作区也会用于从 OctoDay 项目页新建的任务。</p>
              <div className="help-table-wrap">
                <table className="help-table help-table--sharing">
                  <thead><tr><th scope="col">共享迭代设置</th><th scope="col">GUI 读取范围</th></tr></thead>
                  <tbody>
                    <tr><td>自动使用已激活的迭代</td><td>项目资料和当前激活迭代的资料。当前没有激活迭代时，只提供项目资料。</td></tr>
                    <tr><td>指定一个迭代</td><td>项目资料和指定的迭代资料。该迭代归档后，只提供项目资料，可以重新选择关联。</td></tr>
                    <tr><td>只使用项目资料</td><td>项目背景和项目通用要素。</td></tr>
                  </tbody>
                </table>
              </div>
              <p className="help-text">每个 worktree 可以单独关联迭代。在同一个目录切换 Git 分支时，继续沿用该目录的关联。并行做报名页和接口联调时，可以分别打开两个 worktree，并给它们各自选择迭代。</p>
            </section>
            <section className="help-subsection">
              <h3>要素如何被读取</h3>
              <p className="help-text">工作区上下文返回允许共享的项目和迭代 Agent 指引，并标出默认按需读取的要素。含有同级敏感要素的优先指引不会通过 MCP 返回。要素索引标明名称、类别、来源和 ID，同名要素也可按各自 ID 查阅。</p>
              <div className="help-table-wrap">
                <table className="help-table help-table--sharing">
                  <thead><tr><th scope="col">要素</th><th scope="col">按需读取时返回</th></tr></thead>
                  <tbody>
                    <tr><td>文本</td><td>要素全文和解析说明。</td></tr>
                    <tr><td>URL</td><td>通常返回原链接。勾选「任务开始时读取内容」且未绑定账户时，MCP 可以读取在线正文。长文档可按返回的页码继续读取。</td></tr>
                    <tr><td>绑定账户的 URL</td><td>原链接和访问提示。请使用目标客户端有权访问的账户打开。</td></tr>
                    <tr><td>文件或文件夹</td><td>项目内返回相对路径，项目外返回本机绝对路径。GUI 用自己的工作区权限读取。</td></tr>
                    <tr><td>排除敏感要素</td><td>仅提供索引信息。可在编辑要素时选用这个设置。</td></tr>
                  </tbody>
                </table>
              </div>
            </section>
            <section className="help-subsection">
              <h3>来回切换时会用到哪些资料</h3>
              <ul className="help-list">
                <li>在 OctoDay 修改项目背景或要素后，GUI 下一次调用 MCP 会读取新版。两边打开同一个 worktree，也能看到对方保存的代码。</li>
                <li>GUI 的已有会话仍保留此前读过的内容。切换迭代后，可让当前 Agent 重新读取工作区上下文，或打开新会话加载当前简报。</li>
              </ul>
            </section>
            <section className="help-subsection">
              <h3>在外部 GUI 继续 OctoDay 任务</h3>
              <ul className="help-list">
                <li>在 GUI 中说「继续 OctoDay 的报名页任务」即可。Agent 会通过 MCP 搜索当前工作区和共享迭代中的未归档任务，合并同一任务的多轮记录。只有一个匹配时直接读取，多个匹配时会请你选择。</li>
                <li>选择「只使用项目资料」时，只能找到当前工作区未关联迭代的任务。找不到任务时，确认 GUI 打开的 worktree 和「共享迭代」与任务一致。</li>
                <li>Agent 按需读取任务目标、最新保存的阶段结果、交接摘要、文件变更和验证结果。下一步根据执行状态与交付证据给出，例如在 OctoDay 回复问题或放行下个阶段。执行已结束时会显示结果。长篇任务文本会截取，完整内容和目标附件可在任务详情查看。要素全文可继续按索引读取。</li>
                <li>需要发送给别人或留存快照时，在任务详情打开「任务执行 → 更多操作 → 导出交接」，可复制或下载 Markdown。</li>
                <li>项目归档后，MCP 仍可读取该项目工作区的资料和任务，但 OctoDay 不会再接受该项目的新任务。</li>
              </ul>
            </section>
            <section className="help-subsection">
              <h3>共享问题排查</h3>
              <div className="help-faq">
                <details><DisclosureSummary>GUI 没有显示 OctoDay 工具</DisclosureSummary><p>确认 OctoDay 本机服务在线，GUI 打开的是登记目录或关联的 worktree。在「共享上下文」检查配置状态，必要时点「重新检查」。如果提示配置格式有误或已有同名连接，先核对该配置，再重新打开工作区并按客户端提示启用。</p></details>
                <details><DisclosureSummary>只能看到项目要素，或迭代与预期不符</DisclosureSummary><p>核对「工作区」与「共享迭代」，确认迭代仍可用。使用自动模式时，到迭代详情点「激活迭代」。需要查看恢复入口时，展开项目页的「已归档迭代」或左侧的「已归档项目」。</p></details>
                <details><DisclosureSummary>怎样停止外部客户端访问</DisclosureSummary><p>在「共享上下文」点「停用自动接入」即可停止自动连接提供资料。若曾生成手动配置，可再点「撤销手动 MCP 连接」。</p></details>
              </div>
            </section>
          </div>
        </section>

        <section className="panel help-section" id="help-data" tabIndex={-1}>
          <div className="panel-header"><div className="icon-heading"><div className="section-icon"><Database size={20} /></div>
            <div><h2>数据、偏好与维护</h2><p>管理本机数据目录、备份、恢复和界面偏好。</p></div></div></div>
          <div className="help-body">
            <section className="help-subsection">
              <h3>数据目录</h3>
              <ul className="help-list">
                <li>workbench.sqlite 保存项目、迭代、要素、任务和事件；workbench.sqlite.key 保存账户与 API Key 的加密密钥。</li>
                <li>服务运行时，可在「存储管理」创建一致性备份。手动复制数据时，请先停止服务并保留数据库和对应密钥；需要保留界面偏好时，一并复制偏好文件。</li>
                <li>在「设置」可以切换数据目录：当前数据会复制到新目录，旧目录原样保留，可以当作备份。切换会等待运行中的任务结束。</li>
                <li>一个数据目录同一时间只能被一个 OctoDay 服务使用。</li>
                <li>已结束任务的原始事件、Agent 正文分片和工具事件会分块无损压缩。升级后打开数据目录会处理旧记录，任务详情仍可回看完整输出和原始载荷。</li>
              </ul>
            </section>
            <section className="help-subsection">
              <h3>存储管理</h3>
              <ul className="help-list">
                <li>在「设置 → 存储管理」点「创建备份」并选择存放位置。OctoDay 会生成独立目录，保存数据库、已有的凭据密钥、偏好和校验清单。备份包含本机凭据，请存放在私人目录。</li>
                <li>点「准备恢复副本」，依次选择备份目录和恢复副本的存放位置。通过校验后，会显示项目、任务、流水线模板和凭据的数量。需要使用副本时，将 <code>OCTODAY_PREFERENCES_FILE</code> 指向提示的偏好文件，再由你启动 OctoDay。恢复准备期间，当前数据目录继续使用。</li>
                <li>打开「设置」里的「存储管理」，查看当前数据库、写入日志和库内可复用空间。勾选要删除的类别，点「清理所选」并确认。清理仅涉及已结束任务，确认后无法恢复。</li>
                <li>「原始调试日志」清理后仍可查看任务正文、工具与日志、会话轮次和用量。「文件差异预览」清理后仍保留文件变更列表，文本差异将无法查看。</li>
                <li>SQLite 会优先复用清理腾出的空间。任务结束后点「回收磁盘空间」可整理数据库并缩小文件。也可以退出 OctoDay，在项目目录运行 <code>pnpm octoday storage:compact</code>，命令会输出整理前后的占用。</li>
              </ul>
            </section>
            <section className="help-subsection">
              <h3>偏好</h3>
              <p className="help-text">前台合并刷新执行活动、待确认经验数和排期摘要。项目资料与偏好在首开、回到前台和定期刷新时读取，保存后更新相关数据。单个模块刷新失败时，该模块显示错误，已加载的内容仍可查看。切到后台后暂停定时刷新，任务详情仍接收实时输出。</p>
              <div className="help-table-wrap">
                <table className="help-table">
                  <thead><tr><th scope="col">偏好</th><th scope="col">作用</th></tr></thead>
                  <tbody>
                    <tr><td>数据目录</td><td>数据库和密钥文件所在的位置。</td></tr>
                    <tr><td>默认引擎</td><td>新建任务未指定执行器时使用；留空则自动选择。</td></tr>
                    <tr><td>默认任务类型</td><td>新建任务预选的类型；留空则由 Agent 判断。</td></tr>
                    <tr><td>最近任务显示数量</td><td>项目页和迭代页显示的最近任务条数，1 到 30，默认 5。</td></tr>
                    <tr><td>打开任务时跟随最新输出</td><td>打开运行中的任务时，执行过程自动滚动到最新内容。</td></tr>
                    <tr><td>外观</td><td>跟随系统、浅色或深色。</td></tr>
                  </tbody>
                </table>
              </div>
            </section>
            <section className="help-subsection">
              <h3>运行维护与开发检查</h3>
              <div className="help-faq">
                <details><DisclosureSummary>如何复跑真实执行器的发布检查？</DisclosureSummary><p>在已启动的工作台服务上，从项目目录运行 <code>node scripts/release-smoke.ts</code> 检查 Codex 和 Cursor 连接。追加 <code>--execute</code> 可用合成资料执行完整检查。要包含厂商 API，可追加 <code>--api</code> 和配置 ID。成功的回归项目会自动归档。</p><p>运行 <code>node scripts/release-baseline.ts</code> 可用临时数据测量备份和恢复。追加 <code>--run</code> 和任务 ID 可读取真实历史的规模，追加 <code>--workspace</code> 和目录可测量实际文件核对耗时。浏览器首开使用 <code>--browser</code>，需要服务已加载待发布版本。</p></details>
                <details><DisclosureSummary>开发时保存代码后，页面会自动更新吗？</DisclosureSummary><p>用 <code>pnpm octoday dev</code> 启动时，前端由 Vite 热更新。保存 <code>server/</code> 或 <code>shared/</code> 下的 TypeScript 后，开发服务会等正在执行和排队的任务结束再自动重启，浏览器随后重新加载。用 <code>pnpm octoday start</code> 运行时，更新代码后请重新构建并重启服务。</p></details>
              </div>
            </section>
          </div>
        </section>

        <section className="panel help-section" id="help-faq" tabIndex={-1}>
          <div className="panel-header"><div className="icon-heading"><div className="section-icon"><BookOpen size={20} /></div>
            <div><h2>常见问题</h2><p>按现象排查执行、资料、排期和归档问题。</p></div></div></div>
          <div className="help-body">
            <section className="help-subsection">
              <h3>执行与连接</h3>
              <div className="help-faq">
                <details><DisclosureSummary>服务重启后，运行中的任务去哪了？</DisclosureSummary><p>执行未结束的任务会标记为「已中断」。在任务详情的「恢复中断任务」核对现场和保留的补充消息后，可以继续会话、用交接开启新会话或重试原阶段。</p></details>
                <details><DisclosureSummary>终端里已登录引擎，工作台却显示未登录？</DisclosureSummary><p>先核对 CLI 路径、启动终端的环境变量和 CODEX_HOME 是否一致；修改 PATH 后请从对应终端重启工作台。安装位置不是默认路径时，在「引擎与 API」填写可执行文件的完整路径。</p></details>
                <details><DisclosureSummary>为什么新任务没有立刻执行？</DisclosureSummary><p>同一或目录重叠的任务需要排队，避免同时修改同一工作目录；不同目录会并行执行。</p></details>
                <details><DisclosureSummary>任务开始后，Agent 没有读到刚改的资料？</DisclosureSummary><p>任务使用的是开始那一刻的项目背景和要素。资料在保存后改过时，待开始任务的详情会列出差异。已经执行中的任务不会中途刷新，可以在阶段失败后重试并勾选「使用最新项目、迭代和要素」。</p></details>
                <details><DisclosureSummary>提示词优化突然关闭了？</DisclosureSummary><p>如果它使用的厂商 API 被删除，系统会自动关闭优化并清空执行器；重新配置 API 后再次开启即可。</p></details>
              </div>
            </section>
            <section className="help-subsection">
              <h3>归档与计划</h3>
              <div className="help-faq">
                <details><DisclosureSummary>为什么不能归档某个任务？</DisclosureSummary><p>任务需要已经发起过执行并处于结束状态才能归档，待开始和执行中的任务不行。从未开始的任务可以先开始再停止。有续改记录的任务要到「任务记录」整组归档。</p></details>
                <details><DisclosureSummary>提示「请先恢复归档项目」或「请先恢复归档迭代」怎么办？</DisclosureSummary><p>在任务记录或任务详情中查看归档来源，前往恢复对应的项目或迭代。若项目和迭代都曾单独归档，请先恢复项目，再恢复迭代。</p></details>
                <details><DisclosureSummary>归档和删除有什么区别？</DisclosureSummary><p>归档会保留内容，随时可以恢复。已归档的任务可以在任务记录里永久删除整个会话。项目归档后可通过二次确认永久删除，项目下的迭代、任务记录和资料会一并清理。</p></details>
                <details><DisclosureSummary>为什么计划的「开始」或「完成」不可用？</DisclosureSummary><p>开始只对未开始计划开放，完成只对进行中计划开放。只有进行中的计划会在结束日期过去后标记逾期，可「延期到今天」；未开始计划即使结束日期已过仍按未开始处理，开始时会把结束日期顺延到今天。</p></details>
              </div>
            </section>
          </div>
        </section>
      </div>
    </div>
  </>
}
