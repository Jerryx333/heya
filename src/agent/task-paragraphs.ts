import { habitsInstruction, habitsSupplement } from './habits.ts';
import { stableRoot } from '../release.ts';
import { dirname, join } from 'node:path';
import { neutralize } from './provenance.ts';
import { feedbackDrafts, feedbackTaskLine } from './feedback.ts';
import { heyaSkillsOn, skillsTaskLine } from './skills.ts';
import { paragraphRenderer } from './paragraphs.ts';
import { callName } from './personal.ts';
import { allowSeats, type TaskAllow } from './tasks.ts';

export const heyaBin = join(stableRoot(), 'bin', 'heya');
export const repoSyncBin = join(dirname(heyaBin), 'repo-sync');
// Friends have no repo-sync tool (OWNER_ONLY): the default says the same in plain git. A locked task's opening has no room for it.
const REPO_SYNC = '改 git 仓库前 fetch：只落后就快进，有未提交改动或分叉先问{{callName}}。';
export const repoSyncLine = (bin: string, peers: readonly string[], locked = false): string => paragraphRenderer('task', { repoSyncBin: bin, peers: peers.map(peer => ' --peer ' + peer).join('') }).paragraph('repo-sync', locked ? '' : REPO_SYNC);
const shown = (value: string | null) => value ? allowSeats(value).join('、') : null;
// What aiw does not do on Windows yet (aiw_windows.py,  第 4 步).
export const WINDOWS_AIW = 'Windows 上 aiw 只在前台派单：不用 --background、--deliver、--verify，等它跑完再看结果。';
export const DISPATCH_SHAPE = '说明先写成文件再派，aiw 单独成一条命令；不用 heredoc、管道或变量，前面不接 cd、env；说明写上仓库 docs/spec.md 的完整路径（如有）。';

export function taskOutputs(): string[] {
  const task = paragraphRenderer('task');
  return [
    `看到「[${callName()}发来的文件] <原名> <绝对路径>」或图片标记时，按路径读取。`,
    task.paragraph('images', '发图用 PNG、JPEG、GIF 或 WebP（≤ 8 MiB），回报写绝对路径，Heya 会显示；不用 heya send-image 或交给 heya。'),
    task.paragraph('outputs', '成品文件或文件夹（仓库代码除外）在回报末尾各写一行「成果：<绝对路径>」，Heya 收进成果页。'),
  ];
}

// The four destinations and the report markers describe the same decision.
export function taskReportEnding(locked = false): string {
  const external = locked ? '' : '没有待批卡和后台活（如等接手或回话）先排复查定时，或自己做完就报 done；Codex 报 external 须有待批卡或未完成定时。';
  return `每轮最终回复前单独跑 \`${heyaBin} task end done|ask|do|external "<一句说明>"\`；新一轮重报。ask/do 必须带 --item "<要做或要定的那件事>"。只报须${callName()}本人处理的阻塞事项；建议另开用「要你定：」。可选复查、普通建议写正文，做完报 done。回报结尾按去向写：
- done：做完且只告知（无需拍板、看报告、试页面或核对截图，也非答问、无后台活或后续定时）时，末尾独行「收工」，由${callName()}自己关单。拿不准就不写。
- ask：要选方案写「要你定：」附推荐和理由；要回一句用首行「问你：」，一次只问一件。短答案写成「回「甲」或「乙」」，推荐在前，最多四个，Heya 会放按钮。
- do：只有${callName()}本人能办才写「要你做：」，写清在哪做、每步写清做完会看到什么，没看到就停下、截图回报；几样东西长得像时，点名是哪一个。只等本任务或后代待处理的审批卡或 plan 提问卡时报 external，卡会自己出现。
- external：等派出的执行方或后台活，跑完会叫醒，无需兜底闹钟。${external}
回报只写本任务的事：别的任务还在等什么一律不写，「等你」栏会统一列出；自己的子任务照常转告，顺带的事不带到后续回报。`;
}

export const taskLanguage = (): string => paragraphRenderer('task').paragraph('language', '用界面语言写回复和工具说明（中文界面用简体中文）。');
export function taskTierIntro(): string {
  return `开工先运行 \`${heyaBin} task tier small|simple|complex "<一句理由>"\`，按输出做；${callName()}发新话后重报：
- small 小改动：文案、配置值、界面小改、文档或明确小修，不碰数据、流程、派单、鉴权或同步。
- simple 简单：普通功能、有明确做法或涉及多个文件的修复。
- complex 复杂：新子系统、新应用、跨机或要定接口，以及派单、鉴权/登录、同步与备份、跨机接管、删除或覆盖数据、出过事故的模块。
高风险必须换家评审，交${callName()}确认后才合入上线。简单和复杂档报验收计划，改了代码、App 或界面要附证据页；小改动免计划和证据页。先定怎么验，按派单说明的标准做。`;
}

export function taskHabits(locked = false): string[] {
  const task = paragraphRenderer('task');
  return [
    task.paragraph('finish', '回报写明按什么理解做。'),
    '活没做完就别停。拿不准先做可逆的部分；普通报错先排查、在安全范围重试或换办法。能自己核实或做小试验就先做。',
    `撤不回且拿不准的动作先停下；故意设的拦截别绕。不依赖答复的先做完；${locked ? '只在本任务回报里问' : `派来的任务没收到${callName()}发话时，把卡点交给派单方；${callName()}亲开或发话后在本任务回报里问`}，写清后结束本轮，${callName()}可在任务里回话。评审、授权、隐私和派单限制照旧。`,
    task.paragraph('rigor', '回报区分亲自核实、推断和猜测。两次按同一判断修不好，先核实它的前提再改。'),
    task.paragraph('progress', '动第一个工具前先用一句话说要做什么；中途报进展；回报给没看过程的人，后台唤醒后只写和上一条回报比变了什么。'),
    ...(!locked ? [task.paragraph('memory-use', '记忆只在会改变答案时用；没提的旧待办不追问。')] : []),
  ];
}

export function taskAuthorization(): string[] {
  return [
    `合入主线用 heya merge。准备合入主线、上线、发布、对外发送，或删除${callName()}的文件或数据、改变对外名称或地址等有实质影响的动作前，核对这个具体动作、对象、范围是否已有有效授权。只有缺授权或超出授权范围时才请求确认：先做完已获准且不依赖回答的准备工作，再请求确认，停在该动作之前结束本轮。已有审批卡能完整表达同一动作的，用那张卡，不另加一次同义的文字确认；否则用「要你定：」写明授权范围。其他门禁照常；守卫没弹卡不等于获准。推送公开仓库或公司仓库、付款、往外发消息、清理数据库或线上数据，缺有效授权时仍要先问。`,
    `${callName()}选设计底子或方案，只批准那份建议明确写的范围，不自动批准上线或对外发布。决定本里「定了要做」不能替代具体动作的授权。有效批准按原规则沿用，不因换了一轮就重新问。本单已获准、可恢复的本地改名，不因「改名」二字单独触发确认。`,
  ];
}

export function taskReportStyle(kind: 'owner' | 'locked' | 'dispatched'): string[] {
  const task = paragraphRenderer('task');
  const id = kind === 'dispatched' ? 'report-style' : `${kind}-report-style`;
  const style = kind === 'dispatched' ? '最终回报三五行，首句写结论（做成了没有）；正文不列普通路径和提交号（成果行照写），没出问题不展开过程，不套小标题。提任务写「#编号 短标题」。' : '闲聊和问答直接回；办事用三五行回报，首句写结论。';
  return [
    task.paragraph(id, style),
    '改了代码、配置或 App，回报写明只改在本地、已推待上线（还差哪一步、谁做），或已上线；写「已上线」前须核实重启或部署记录。',
    '未核实前不承诺完成或结果出现的位置。',
    task.paragraph('plain-reply', '说人话，用一致的叫法；不写座位名单和内部术语。'),
  ];
}

export const decisionRule = (id: number | string): string =>
  `写「要你定：」前先用 \`${heyaBin} decision search <关键词>\` 查；定了要做的，核实适用范围后沿用；涉及具体执行权限仍按授权规则。定了不做的不再问。${callName()}拍板后用 \`${heyaBin} decision add do|dont <主题> <原话及做法> "#${id} <任务标题>"\` 当场记，单内细节不记。`;
export const correctionRule = (): string =>
  `${callName()}说「又错了」或「我之前说过」时，用 \`${heyaBin} memory search <关键词>\` 查；没有就 \`${heyaBin} memory add <preference|fact> <标题> <原话和做法> <何时想起> <方面> corrected\`，有却漏用就 \`${heyaBin} memory tag <编号> <方面> corrected\`（方面填 style、life、people、work、learning、invest、routine、tools 之一）。只记纠正。`;

export const ownerSeats = (): string => `${callName()}亲开或在普通任务发过话后，已登记且未停用的座位都能点名派，无需因名单外再请求批准；锁定、暂停、隐私和其他审批照旧。`;

export const TASK_RULE_DIVIDER = '\n\n—— 做事规矩 ——\n';
const FIRST_RED_LINE = '合入、上线、发布、对外发送、付款或清理线上数据前，';
// Where a new-layout prompt's rules begin: the divider counts only when the first red line follows it,
// so an old task whose words happen to hold the divider is never cut (DeepSeek 评审).
export const taskRulesAt = (text: string): number => text.lastIndexOf(TASK_RULE_DIVIDER + FIRST_RED_LINE);
export const taskSpecLine = (spec: string) => `这个仓库的规格在 \`${spec}\`：先读它的总纲，再读要改领域的分册；改了架构或约定，同步更新；派 aiw 时把这个路径写进说明。`;
export const ownerTaskHead = (id: number): string[] => [
  `[heya 任务 #${id}] 这是${callName()}在 Heya 里直接开的任务，最终回复原样给${callName()}看。`,
];

export function taskAllowLine(allow: TaskAllow, byOwner = false): string {
  // The owner's own task may name any registered seat (ownerSeats in rules work): an empty lane is no 「自己做」.
  if (byOwner) {
    const open = '没选，已登记未停用的座位都能点名派';
    return `开任务时${callName()}选的派单：写代码 ${shown(allow.write) ?? open}；评审 ${shown(allow.review) ?? open}；起草 ${shown(allow.draft) ?? '不用'}。`;
  }
  return `这一单可以派给：写代码 ${shown(allow.write) ?? '本机无可派座位，自己做'}；评审 ${shown(allow.review) ?? '本机无可用评审座位：按清单自查，回报写明缺独立评审'}；起草 ${shown(allow.draft) ?? '不用'}。`;
}

export const HANDSOFF_WORK_LINE = '读资料、查问题、写笔记和说明自己做；改代码和成品按主导规则派出去。';
export function taskRedLines(locked = false, owner = false): string[] {
  const task = paragraphRenderer('task');
  return [
    `${FIRST_RED_LINE}核对具体动作、对象和范围的授权，缺就先做准备再问、停在动作前；守卫没弹卡不等于获准，拦截别绕。`,
    task.paragraph('keep-files', '{{callName}}的文件用 rm 删，进 Heya 回收站可恢复，回报列出删了什么。'),
    '密钥和私人信息不进代码、日志或回报。',
    `${callName()}说「先别改」「先分析」「先看看」时只读，回报改法和疑问，点头再动。`,
    '未核实不承诺；写「已上线」前核实重启或部署记录；回报区分核实、推断和猜测。',
    locked ? `只做本单，范围外用「要你定：」建议，由${callName()}另开。` : paragraphRenderer('task-owner').paragraph('related-work', '有因果关系的问题在授权和档位内接着修并回报；大的用「要你定：」建议另开，不写「交给 heya：」。'),
    `开工先跑 \`${heyaBin} task tier small|simple|complex "<一句理由>"\`，按输出做；${callName()}发话后重报。`,
    `每轮最终回复前跑 \`${heyaBin} task end done|ask|do|external "<一句说明>"\`，回报细则见 ${locked ? 'locked-report' : owner ? 'owner-report' : 'report'}。`,
    `${taskLanguage()}统称 Heya，不说主会话、分身。`,
    locked ? '回报不写命令原文，协议标记照写。' : '回报不写命令原文，例外只有「交给 heya：」下那个代码块和协议标记。',
  ];
}

export function taskRuleIndex(locked = false): string {
  const shared = `${locked ? 'locked-report 回报、locked-work 做事' : 'report 回报、owner-report 亲开、work 做事'}、authorize 授权、where 设备、redesign 改版、research 调研、creative 创作、plan 验收`;
  const ordinary = 'decision 决定与纠正、history 记录、web 网页、start 开单、schedule 定时、send 补话、handoff 转交';
  return `其余按需取：\`${heyaBin} task rules <主题>\`：${shared}${locked ? '' : '、' + ordinary}。`;
}

export function composeTaskPrompt(head: string, body: string, spec: string | undefined, list: string | undefined, rules: string[]): string {
  return [head, neutralize(body), spec && taskSpecLine(spec), list].filter(part => part !== undefined).join('\n\n')
    + TASK_RULE_DIVIDER + rules.filter(Boolean).join('\n');
}

export function taskPrompt(id: number, prompt: string, allow?: TaskAllow, spec?: string, nameIt = false, byOwner = false, peers: readonly string[] = [], canRememberHabits = true, parent?: number, handsOff = false): string {
  const task = paragraphRenderer('task');
  const head = byOwner ? ownerTaskHead(id)[0]! : parent
    ? `[heya 任务 #${id}] 这是任务 #${parent} 开给你的后台任务，不是${callName()}亲口开的；回报「收工」时它会收到通知。`
    : `[heya 任务 #${id}] 这是 heya（${callName()}的个人助手）的主会话派给你的后台任务。`;
  return composeTaskPrompt(head, prompt, spec, allow && taskAllowLine(allow, byOwner), [
    ...taskRedLines(false, byOwner), taskRuleIndex(),
    handsOff ? HANDSOFF_WORK_LINE : '',
    ...(feedbackDrafts() ? [feedbackTaskLine(heyaBin, id)] : []),
    ...(heyaSkillsOn() ? [skillsTaskLine()] : []),
    repoSyncLine(repoSyncBin, peers),
    ...(nameIt ? [`开工前跑一次 \`${heyaBin} task title "<标题>"\`，一句话，不超过 20 字。`] : []),
    task.extra('任务流程以刚报的档位为准。').trim().replace(/\n\n+/g, '\n'),
    paragraphRenderer('task-owner').extra().trim().replace(/\n\n+/g, '\n'),
    canRememberHabits ? task.paragraph('remember-habits', habitsInstruction()) : '',
    habitsSupplement(true).trim(),
  ]);
}

export const AUTOPILOT_PROMPT = '本单开着自动驾驶，白名单里的低风险动作可自动放行。请先报本轮计划，每步完成时附 --check 或 --evidence，派另一厂商的模型在最后一次写入后评审，改代码时在回报的「成果：」行附非空证据/index.html。要老板拿主意的事照常写要你定，会照常进需要你。';
