import { isWindows } from '../platform/os.ts';
import { LEGACY_HANDSOFF_PROMPTS } from './handsoff-flag.ts';
import { taskOutputs, taskReportStyle, taskReportEnding, taskHabits, taskAuthorization, taskTierIntro, decisionRule, correctionRule, ownerSeats, DISPATCH_SHAPE, WINDOWS_AIW } from './task-paragraphs.ts';
import { paragraphRenderer } from './paragraphs.ts';
import { callName } from './personal.ts';
import type { TaskTier } from '../store/task-tiers.ts';

import { defaultTimezone } from '../config/index.ts';
import { scheduleTimeInstruction } from './schedules.ts';

const planLine = (bin: string): string => `开工先用 \`${bin} task plan "<第一步>" "<第二步>" …\` 报验收步骤（简单档 3–5 步，最多 12 步；每步一句，看得出做没做完）；每做完一步跑 \`${bin} task plan --done <第几步>\`，必须附一样验收：\`--check '<命令>'\`（先自己跑，Heya 只核对本任务当前会话在报计划之后原样跑过且成功的记录，不替你执行）、\`--evidence <非空文件绝对路径>\` 或 \`--unverified '<为什么验不了>'\`（记成没验并显示理由）；有未完成且没叫停的步骤不能报 \`task end done\`。计划变了就重报一次（旧的一轮会留着）；${callName()}叫停或不用做的步骤跑 \`${bin} task plan --drop <第几步>\`（不写步号就是剩下的全部）。Heya 的任务列表显示进度（例如 2/5），任务页顶上列出清单。打招呼、闲聊、简单回答不用报。`;

const evidence = '改了代码、App 或界面，做完对照每条验收附证据网页：截图、跑过的命令及真实输出、实测数字；没验到的写明。存为 ~/Downloads/<任务编号>-证据/index.html，截图放同一目录，回报用「成果：」交付。不适用时写「不附证据页：<理由>」。';
const review = '评审或自查逐项查正确性和边界（空值、超长、断网、并发、旧数据），实测包体积、内存和速度差异；界面看排版、交互和使用流程；日期须在原输入里找到出处，否则写「日期待定」；核对所有受影响的表、通知和交接。每个问题附复现命令和真实输出，没跑的标明。自己重跑，复现且属本单范围的在合入前修，未复现的单列回报。';

export function tierSteps(tier: TaskTier, bin: string, handsOff?: boolean): string {
  // Windows has no hands-off mode (src/agent/handsoff-flag.ts): there it is always the plain case.
  const oneExecutor = isWindows ? '自己或由一个执行方做完，按需加评审。' : handsOff === true ? '按主导规则派给一个执行方做完，按需加评审。'
    : handsOff === false ? '自己或由一个执行方做完，按需加评审。'
    : '主导不动手时按主导规则派给一个执行方做完；其余任务自己或由一个执行方做完，按需加评审。';
  const steps: Record<TaskTier, string[]> = {
    small: ['小改动：按明确范围改 → 自测 → 回报写跑了什么和结果。免计划、证据页、评审。涉及高风险模块立即重报 complex。'],
    simple: ['简单：先读代码定做法，把这一项写进 3–5 步验收计划，再改和自测。', planLine(bin), oneExecutor,
      '做一次评审，派已获准的评审座位。有可用的异厂商座位优先换家，没有评审座位就按清单自查并写明。', review, evidence],
    complex: ['复杂：动手前用「要你定：」交{{callName}}确认 3–5 条验收标准，写清做到什么、在哪里看到算成、容易漏的场景。确认后再开工。',
      '从零做大模块先比设计（design-twice）：有可用且获准的另一家模型就各出一份骨架，否则自行提出两份；选一份补入另一份的长处，存下设计并单独提交骨架，再写代码。',
      '报验收计划，写代码并自测。', planLine(bin), oneExecutor,
      '必须由获准且与执行方不同厂商的模型评审（按厂商算）。没有合适座位先按清单自查，写明缺独立评审，等补评审；检查和修正后交{{callName}}确认，再合入上线。', review, evidence],
  };
  return paragraphRenderer('task').paragraph(`tier-${tier}`, steps[tier].join('\n'));
}

const rules: Record<string, (heyaBin: string, timezone: string, now: number) => string> = {
  report: () => [...taskOutputs(), ...taskReportStyle('dispatched'), taskReportEnding()].join('\n'),
  'owner-report': () => [...taskOutputs(), ...taskReportStyle('owner'), taskReportEnding()].join('\n'),
  'locked-report': () => [...taskOutputs(), ...taskReportStyle('locked'), taskReportEnding(true)].join('\n'),
  authorize: () => taskAuthorization().join('\n'),
  work: () => isWindows ? [...taskHabits(), taskTierIntro(), ownerSeats(), '大改动拆成几次小编辑。', '在已授权范围内自行读资料、测试、安全重试、编辑提交和使用执行或评审资源。旧笔记与现状冲突先核实，明确决定和禁令照旧。', '派单用 aiw <座位> <目录> <超时秒> <说明文件>，不用角色名。' + DISPATCH_SHAPE, WINDOWS_AIW].join('\n') : [...taskHabits(), taskTierIntro(), ownerSeats(), '大改动拆成几次小编辑。', '主导不动手时按主导附则派出代码和成果；其余任务在已授权范围内自行读资料、测试、安全重试、编辑提交和使用执行或评审资源。旧笔记与现状冲突先核实，明确决定和禁令照旧。', '派单用 aiw <座位> <目录> <超时秒> <说明文件>，不用角色名。' + DISPATCH_SHAPE].join('\n'),
  'locked-work': () => [...taskHabits(true), taskTierIntro(), '大改动拆成几次小编辑。'].join('\n'),
  decision: () => [decisionRule('<本任务编号>'), correctionRule()].join('\n'),
  dispatch: () => isWindows ? 'Windows 暂不支持主导不动手模式。' : LEGACY_HANDSOFF_PROMPTS[1].trim(),
  history: (heyaBin) => `排查任务时，可用 \`${heyaBin} history task <编号>\` 看普通任务记录、\`${heyaBin} history trace <编号> [步数]\` 看卡点、\`${heyaBin} history search --task <编号> <关键词>\` 搜记录，再用 \`${heyaBin} history show <会话> <第几条>\` 翻原文。这些只读入口允许私密座位上的任务查看其他普通任务；锁定任务、主聊天和频道会话不开放，不能代替其他任务确认弹窗或执行操作。`,
  web: (heyaBin) => `要把成果发布成网页（Artifact）时，这个工具默认没带：单独跑一次 \`${heyaBin} task web\`，再用一句话说明正在打开网页工具、结束这一轮；会话会带着它重开并收到「接着做」。发布完、回报之前，用 TaskStop 停掉它留在后台的「live updates for artifact」同步，停了网页照样在。`,
  where: (heyaBin) => `要知道${callName()}此刻用哪台设备、人在哪（动屏幕、操作微信、往手机装东西之前）时，跑 \`${heyaBin} where\` 查；消息里不再写设备。`,
  start: (heyaBin) => `${callName()}在这个任务里明说要另开一个任务时（点了你建议另开的「要你定：」下面的「按建议做」也算），直接用 \`${heyaBin} task start --title <标题> [--cwd <目录>] -\` 开（说明从 stdin 传，写清目标、范围和验收），无需先运行 \`heya task list\`；列表等管理命令被拒不代表不能新建。开出来的是本任务的子任务，${callName()}只在本任务里看和回话：对${callName()}说「我在后台分一路去做某某，做完或有事要你拍板时我在这里告诉你」，不说「另开一单」「新任务 #编号」，不让${callName()}去别处看；${callName()}没说就不开。`,
  schedule: (heyaBin, timezone, now) => `${scheduleTimeInstruction(timezone, now)}${callName()}要排定时事项时，先 \`${heyaBin} schedule list\` 看有没有重的，再自己单独跑一条 \`${heyaBin} schedule add --title <标题> --at <YYYY-MM-DD HH:MM>|--daily <HH:MM>|--weekdays <HH:MM>|--weekly '<Mon…Sun> <HH:MM>' '<到点要做的事>'\`（要做的事直接写在单引号里，不用 $(cat) 也不和别的命令连写），${callName()}在弹出的卡上点批准就排好；不要把命令写给${callName()}去转交。在任务里排的定时，到点会回到这个任务里跑（任务关了才交给主会话）；要取消本任务排的定时，直接单独跑 \`${heyaBin} schedule cancel <编号>\`。`,
  send: (heyaBin) => `要给别的任务补话就直接单独跑 \`${heyaBin} task send <编号> -\`（补的话从 stdin 传，写清来由、要那边做什么和怎么验收），${callName()}没发话也可以（这条适用于任何轮次），但别来回闲聊，一小时最多 6 条；那个任务已经关了，就在本任务用「要你定：」建议另开。`,
  handoff: () => `别的只有主会话能做的事（关任务、取消别处排的定时等），不要让${callName()}复制粘贴：回报里单起一行写「交给 heya：」，紧接着一个代码块，里面只放一条主会话能原样执行的命令（不和别的命令连写）。「交给 heya：」只是系统识别的固定标记，正文不要解释 heya 或主会话。Heya 会在回报下放「交给 Heya」按钮，${callName()}点了就算批准，主会话照原样跑、不再弹卡。`,
  redesign: () => paragraphRenderer('task').paragraph('redesign', '{{callName}}说「改版」「重新设计」时，先用真实数据出 4–5 套整页风格，每套一个 HTML，放进 ~/Downloads/ 下的同一文件夹并在{{callName}}的电脑上打开；重想结构、导航和信息层次。选中或指定混搭后再改代码；小修免。'),
  research: () => paragraphRenderer('task').paragraph('research', '先收齐资料再套技能或模板；长稿先列提纲。调研、分析、方案和对比用三五行回报结论，完整内容另写中文 Markdown 作为成果；需要用图时存 PNG 并在文档引用，Heya 预览不渲染 Mermaid。'),
  creative: () => paragraphRenderer('task').paragraph('creative', '做视频、海报、宣传页、设计稿时先收齐资料，再用模板或技能；创作放开做，交能直接用的成品。'),
  plan: planLine,
};

export const taskRuleTopics = Object.keys(rules).join(' ');
export function taskRules(topic: string, heyaBin: string, timezone = defaultTimezone(), now = Date.now()): string | undefined {
  return Object.hasOwn(rules, topic) ? rules[topic]!(heyaBin, timezone, now) : undefined;
}
