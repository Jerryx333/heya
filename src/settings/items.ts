import { callName } from '../agent/personal.ts';
// Heya 设置页的每一项（、，docs/design/app.md「设置都让 AI 能配」）：唯一清单。
// 守卫规则（settingsGuardRules）、技能里的设置表（settingsTable → skills/heya-use/settings.md）
// 和检查（scripts/settings-check.ts）都从这里来；新加设置项只改这一个文件。
// 只放数据和由数据算出的东西：不 import 业务模块，CLI 和守卫都能轻量地读它。
import type { Route } from '../channels/app/index.ts';
export type SettingPage = 'AI' | '技能' | '设备和账号' | '权限' | '通用' | '体检和反馈' | '快捷键' | 'iPhone';
export type SettingDanger = { command: string; why: string };
export type SettingItem = {
  id: string;
  page: SettingPage;
  // 设置页上的叫法和位置，技能表里原样给 AI 看。
  label: string;
  where: string;
  // 老板会怎么说：AI 凭这些认出是哪一项。
  says: string[];
  // 改它的命令（用法写法）；没有命令的写 personOnly 说为什么只能人做。
  command?: string;
  personOnly?: string;
  // 它覆盖的 App 写接口（`方法 路径`）和本机偏好（Mac `~/.config/heya/<名字>`、iPhone `@AppStorage` 键）。
  routes?: string[];
  local?: string[];
  // 要用户确认的命令：正则对整条 argv（以空格连起来）匹配，只写放宽、删除、收不回的方向。
  danger?: SettingDanger[];
  // 有密钥、密码时，人怎么自己填。
  secret?: string;
  // 只在老板的 Mac 上有（本机脚本），朋友版技能表不列。
  ownerOnly?: true;
};
const AI = '设置 → AI';
export const SETTINGS: readonly SettingItem[] = [
  { id: 'shortcuts', page: '通用', label: '菜单和全局快捷键', where: '设置 → 通用 → 快捷键', says: ['改新任务快捷键', '换一个叫出 Heya 的按键', '快捷键恢复默认'], command: 'heya app shortcut list | heya app shortcut set <id> <按键> | heya app shortcut reset [<id>]', local: ['shortcuts.json'] },
  { id: 'switches', page: '通用', label: '派单：主导不动手、隐私遮罩、新任务默认开自动驾驶', where: '设置 → 通用 → 派单（这台电脑）；iPhone 设置 → 派单', says: ['主导不动手', '隐私遮罩', '新任务默认开自动驾驶'], command: 'heya handsoff on|off|status | heya privacy-mask on|off|status（AI 要你批准才代拨）；自动驾驶默认值由老板在 App 设置里修改', routes: ['POST /api/settings/switches'] },
  { id: 'assistant-name', page: '通用', label: '助手名字', where: '设置 → 通用', says: ['给 Heya 起个名字', '改助手名字'], command: 'heya app assistant-name [<名字>]（空字符串恢复 Heya，只改这台 Mac 的消息署名）', local: ['assistant-name'] },
  { id: 'habits', page: '通用', label: '我的做事习惯', where: '设置 → 通用', says: ['以后都这样做'], command: 'heya habits show | add <一句> | rm <第几条> | set -', routes: ['PUT /api/settings/habits'], danger: [{ command: String.raw`^heya\s+habits\s+(?:rm|set)(?:\s|$)`, why: '删除或替换已记下的做事习惯' }] },
  { id: 'call-name', page: '通用', label: '怎么称呼你', where: '设置 → 通用', says: ['换个称呼'], personOnly: '在设置中填写称呼；留空恢复默认', routes: ['PUT /api/settings/call-name'] },
  { id: 'overview', page: 'AI', label: '看现在的设置', where: '设置各页', says: ['现在是怎么设置的', '谁在检查我的代码'],
    command: 'heya settings [--json]' },
  { id: 'triage.duty', page: 'AI', label: 'GitHub 事件值班电脑', where: '命令行', says: ['换 GitHub 值班电脑'],
    command: 'heya triage duty <电脑名>', danger: [{ command: String.raw`^heya\s+triage\s+duty(?:\s|$)`, why: '更换接收和处理 GitHub 事件的电脑' }] },
  { id: 'dispatch', page: 'AI', label: '允许 AI 把活转给别的 AI', where: `${AI} → 现在是这样分的`, says: ['先别转给别的 AI', '让 AI 互相帮忙'],
    command: 'heya dispatch on | heya dispatch off [--for midnight|2h|forever]', routes: ['PUT /api/dispatch'] },
  { id: 'team.first', page: 'AI', label: '某类活先交给谁（换一个）', where: `${AI} → 现在是这样分的`, says: ['检查换一家 AI', '写代码交给 Codex'],
    command: 'heya team first write|review|draft <座位>', routes: ['PUT /api/seats/roles', 'PUT /app/agents/team'] },
  { id: 'team.guard', page: 'AI', label: '底线：写的代码换一家公司的 AI 检查', where: `${AI} → 怎么分活`,
    says: ['检查要换一家公司的 AI'], command: 'heya team guard cross-vendor-review on|off',
    routes: ['POST /app/team/guard'], danger: [{ command: String.raw`^heya\s+team\s+guard\s+cross-vendor-review\b.*\soff\b`, why: '关掉这条底线后，代码可能由同一家的 AI 检查' }] },
  { id: 'team.rule', page: 'AI', label: '我的规则（某类活交给谁、不行再谁）', where: `${AI} → 高级 → 我的规则`,
    says: ['以后前端都交给 Claude', '删掉那条规则'],
    command: 'heya team rules [--json] | heya team rule add <种类> write|review|draft <座位>… | heya team rule set <编号> <座位>… | heya team rule rm <编号>',
    routes: ['POST /app/team/rules', 'POST /app/team/rules/:id', 'DELETE /app/team/rules/:id', 'POST /app/team/rules/draft', 'POST /app/team/rules/from-task',
      'POST /app/team/offers/accept', 'POST /app/team/offers/dismiss'] },
  { id: 'ai.pause', page: 'AI', label: '来源开关、模型开关（暂停）', where: `${AI} → 我的 AI`, says: ['先别用这个 AI', '把 Codex 打开'],
    command: 'heya ai pause|resume <来源或座位>（也可 heya seat off|on <座位>）', routes: ['POST /app/ais/pause', 'PUT /api/seats/disabled'] },
  { id: 'ai.model', page: 'AI', label: '模型和思考强度', where: `${AI} → 我的 AI → 换模型`, says: ['换个更强的模型', '思考强度调高'],
    command: 'heya ai model <座位> <模型> [<强度>]（可选的模型见 heya ai list）', routes: ['PUT /api/seats/model'] },
  { id: 'ai.chat', page: 'AI', label: '用作聊天', where: `${AI} → 我的 AI`, says: ['聊天换成 Codex'],
    command: 'heya ai chat <座位>（等这一轮结束后换）' },
  { id: 'autopilot.reportAt', page: '通用', label: '自动驾驶日报时间', where: '配置文件 app.autopilot.reportAt（缺省 21:00）',
    says: ['改自动驾驶日报时间'], personOnly: '在配置文件中填写 HH:MM' },
  { id: 'task-topic-routing', page: 'AI', label: '换话题时自动分出子任务', where: '配置文件 app.taskTopicRouting.enabled（缺省关闭）',
    says: ['换个话题就另开子任务'], personOnly: '在 daemon 配置里改 enabled，重启后生效' },
  { id: 'ai.check-suggestion', page: 'AI', label: '让另一家做完把关', where: '设置 → AI → Agent → 分工上方',
    says: ['让另一家把关', '不用这条把关建议'], personOnly: '本机 Heya 中点「好」或「不用」', routes: ['POST /app/agents/check-suggestion'] },
  { id: 'ai.small-model', page: 'AI', label: '起标题、判活类、写规则草稿的小模型', where: '没有界面（加中转站时填写的模型会被自动用上）',
    says: ['任务标题怎么不自动起', '用一句话加规则用不了'], command: 'heya ai small-model auto|off|<账号>（daemon 空闲时自动重启后生效）' },
  { id: 'account', page: 'AI', label: '添加来源、改名、重新登录、删除', where: `${AI} → ＋ 添加来源，来源的「管理」`,
    says: ['帮我加个模型', '加一个中转站', '把 Claude 订阅加进来', '删掉这个账号'],
    command: 'heya account list | add <名字> api --agent claude|codex|pi --base-url <地址> --small-model <模型> [--label <叫法>] --key-dialog | add <名字> chatgpt|claude [--local] | login <名字> | rename <名字> <叫法> | remove <名字>',
    routes: ['POST /api/accounts', 'POST /api/accounts/:name/:action', 'DELETE /api/accounts/:name', 'POST /api/dispatch/install'],
    get secret() { return `密钥不经过你：用 --key-dialog，这台 Mac 屏幕上会弹出输入框让${callName()}自己填；${callName()}不在 Mac 前就请他在设置 → AI → 填 API 密钥添加中转站里填。订阅登录是${callName()}在浏览器里自己登。`; },
    danger: [{ command: String.raw`^heya\s+account\s+(?:remove|logout)\b`, why: '会删掉或登出这个 AI 账号，正在用它的座位就用不了了' }] },
  { id: 'ai.providers', page: 'AI', label: '填 API key 的供应商（存在本机钥匙串里）：添加、换密钥、拉模型、用在哪些 Agent、停用、删除', where: `${AI} → 供应商`,
    says: ['加一个 DeepSeek 的 key', '换一下这个密钥', '这个 key 也给 Codex 用'],
    command: 'heya provider migrate（重试旧供应商迁移）；其余在设置 → AI → 供应商里操作',
    routes: ['POST /api/ai/providers/migrate', 'POST /api/ai/providers', 'POST /api/ai/providers/:id/:action', 'DELETE /api/ai/providers/:id'],
    get secret() { return `密钥不经过你：请${callName()}在设置 → AI → 供应商里自己填，Heya 把它存进本机钥匙串。`; } },
  { id: 'devices.cloud', page: '设备和账号', label: '批准新设备、移除账号里的设备', where: '设置 → 设备和账号 → Heya 账号、我的设备',
    says: ['让我的新手机连上', '把旧手机移掉'], command: 'heya app cloud status | heya app cloud allow <设备> | heya app cloud remove <设备>',
    routes: ['POST /api/cloud/pending'],
    danger: [{ command: String.raw`^heya\s+app\s+cloud\s+(?:allow|remove|leave)\b`, why: '会让一台设备能用或不能再用你的 Heya，或让这台退出 Heya 账号' }] },
  { id: 'devices.revoke', page: '设备和账号', label: '撤销配对过的设备', where: '设置 → 设备和账号', says: ['撤销那台设备'],
    command: 'heya app devices | heya app revoke <设备>', danger: [{ command: String.raw`^heya\s+app\s+revoke\b`, why: '撤销后这台设备再也连不上，要重新配对' }] },
  { id: 'devices.account', page: '设备和账号', label: 'Heya 账号登录、退出', where: '设置 → 设备和账号 → Heya 账号', says: ['退出 Heya 账号'],
    get personOnly() { return `登录要${callName()}输密码或在浏览器里点；退出会断开这台 Mac，让${callName()}自己点`; } },
  { id: 'devices.connection', page: '设备和账号', label: '这台的连接：改走中转 / 切回原路、解除配对', where: '设置 → 设备和账号 → 这台的连接 → 高级',
    says: ['连不上了'], get personOnly() { return `是这台 Mac 上 Heya 自己的连接，改了可能断开；连不上时先查原因，再请${callName()}点`; } },
  { id: 'devices.host', page: '设备和账号', label: '主机：把主机交给另一台', where: '设置 → 设备和账号 → 我的设备', says: ['主机换成家里那台'], ownerOnly: true,
    get personOnly() { return `跨机接管，${callName()}自己在设置里点`; } },
  { id: 'devices.xhz', page: 'AI', label: '小浣熊账号池', where: `${AI} → 小浣熊来源`, says: [], ownerOnly: true, get personOnly() { return `${callName()}的本机脚本，在设置里点`; } },
  { id: 'permissions', page: '权限', label: '完全磁盘访问、屏幕录制、辅助功能', where: '设置 → 权限', says: ['Heya 读不了我的文件', '截不了屏'],
    command: 'heya privacy [--json] | heya privacy open full-disk|screen|accessibility',
    get personOnly() { return `macOS 只让${callName()}自己在系统设置里打勾；命令只查现状、打开那一页，打完勾再查一遍`; } },
  { id: 'theme', page: '通用', label: '跟随系统 / 亮色 / 暗色，配色', where: '设置 → 通用', says: ['换成暗色', '换个蓝色主题'],
    command: 'heya app theme [warm|indigo|mist|slate|mono|orchestra|purplegold|pumpkin|potion|bloodmoon|abyss|christmas] [--mode system|light|dark]（后六套始终深色）（这台 Mac 的 Heya，当场换）', local: ['theme', 'appearance'] },
  { id: 'language', page: '通用', label: '语言：跟随 macOS / 简体中文 / English', where: '设置 → 通用 → 语言', says: ['Heya 换成英文', '界面用中文', '语言跟系统走'],
    command: 'heya app language [system|zh-Hans|en]（这台 Mac 的 Heya，当场换）', local: ['language'] },
  { id: 'task-page', page: '通用', label: '任务页：显示 Open in Terminal', where: '设置 → 通用 → 任务页', says: ['任务页加个在终端打开的按钮', '把 Open in Terminal 藏起来'],
    command: 'heya app task-page open-in-terminal show|hide（这台 Mac 的 Heya，当场换）', local: ['task-page.json'] },
  { id: 'crash-reports', page: '体检和反馈', label: '崩溃报告自动发给作者', where: '设置 → 体检和反馈', says: ['崩溃了自动发报告', '别发崩溃报告'],
    command: 'heya app crash-reports on|off|ask', local: ['crash-reports'],
    danger: [{ command: String.raw`^heya\s+app\s+crash-reports\s+on\b`, why: '打开后 Heya 崩溃时会自动把报告发给作者，不再问你' }] },
  { id: 'feedback', page: '体检和反馈', label: '给作者写反馈', where: '设置 → 体检和反馈', says: ['Heya 这里不好用，告诉作者', '反馈一下', '这是 bug 吧', '要是能……就好了'],
    command: 'heya feedback draft --what <哪里不好> [--quote <原话>] [--task <编号>]（只起草，发不发由人点）', routes: ['POST /api/feedback/:id'] },
  { id: 'iphone.memory', page: 'iPhone', label: '记忆', where: 'iPhone 设置 → 记忆', says: ['记住我不吃辣', '忘掉那条'],
    command: 'heya memory add|edit|archive|search …', routes: ['PATCH /api/memory/:id', 'DELETE /api/memory/:id', 'POST /api/memory/:id/restore'] },
  { id: 'iphone.local', page: 'iPhone', label: '手机的主题、语言、地点（家、办公室）', where: 'iPhone 设置 → 主题、语言、地点', says: ['手机换暗色', '手机换成英文', '把这里设成家'],
    get personOnly() { return `存在手机上；地点要用手机当时的位置，请${callName()}在手机上点`; }, local: ['heya.theme', 'heya.appearance'] },
  { id: 'iphone.taskAlert', page: 'iPhone', label: '新消息提醒（震动、声音）', where: 'iPhone 设置 → 新消息提醒', says: ['手机来新消息别震了', '任务页来回复响一声'],
    get personOnly() { return `存在手机上，请${callName()}在手机上点开关`; }, local: ['heya.taskAlert.vibrate', 'heya.taskAlert.sound'] },
  // 技能页（docs/design/app.md「Heya 技能页和技能商店」）。
  { id: 'skills.list', page: '技能', label: '看装了哪些技能、商店里有什么', where: '设置 → 技能', says: ['我有哪些技能', '商店里有什么技能'],
    command: 'heya skills [--json] | heya skills refresh', routes: ['POST /api/skills/refresh'] },
  { id: 'skills.add', page: '技能', label: '安装、导入、更新技能', where: '设置 → 技能 → 精选 / 在用 → 添加技能', says: ['装一下那个体检技能', '把这个 GitHub 上的技能装进来', '技能有新版就更新'],
    get command() { return `heya skills add <商店里的名字|文件夹|GitHub 链接> | heya skills update [<名字>|--all] | heya skills apply <预览编号> [--confirm …]（add 说要${callName()}点头时，把它列的内容告诉${callName()}再跑 apply）`; },
    routes: ['POST /api/skills/plan', 'POST /api/skills/apply'],
    danger: [{ command: String.raw`^heya\s+skills\s+apply\b.*\s--confirm\b`, get why() { return `这个技能带程序文件、不是商店里的，或会盖掉${callName()}自己加的、改过的同名技能；装上后以后每个任务的 AI 都可能照它说的做`; } }] },
  { id: 'skills.switch', page: '技能', label: '技能开关', where: '设置 → 技能', says: ['先别用那个技能', '把它打开'],
    command: 'heya skills on|off <名字>', routes: ['POST /api/skills/set'] },
  { id: 'skills.borrow', page: '技能', label: '给 Heya 用别的程序里的技能，或收回', where: '设置 → 技能 → 这台电脑上还有…', says: ['Claude Code 里那个技能也给 Heya 用', '别让 Heya 用那个技能了'],
    command: 'heya skills borrow|unborrow <名字>', routes: ['POST /api/skills/borrow', 'POST /api/skills/unborrow'] },
  { id: 'skills.remove', page: '技能', label: '卸载 / 删除技能', where: '设置 → 技能 → 在用 → 该行 ⋯', says: ['把那个技能卸了'],
    command: 'heya skills remove <名字>（留在回收处一周）', routes: ['POST /api/skills/remove'] },
];

// 不是设置的写接口：发消息、任务和研究的操作、配对等，各带一句为什么。
export const NOT_SETTINGS: Readonly<Record<string, string>> = {
  'POST /api/autopilot/report': '关掉日报中选定的已验收任务',
  'PUT /api/tasks/:id/autopilot': '切换这一单的自动驾驶',
  'POST /api/circle/profile': '英语同伴的名字，插件自己的页面',
  'POST /api/circle/prefs': '英语同伴的提醒，插件自己的页面',
  'POST /api/circle/throw': '给英语同伴扔东西，是动作不是设置',
  'POST /api/circle/seen': '扔东西实际播放的回执，是动作不是设置',
  'POST /api/circle/earn': '打对一题攒一个扔的道具，是动作不是设置',
  'POST /api/highlights/dismiss': '要事页「知道了」',
  'POST /api/highlights/recheck-claude': '要事页请求检测 Claude 登录',
  'PUT /app/models/favorites': '模型选择器里点星收藏一个模型，是选模型时的顺手标记，不是设置',
  'POST /app/models/recent': '模型选择器记下刚选的模型，给「最近用过」用，是动作不是设置',
  'POST /api/research': '开一份研究', 'PUT /api/research/:slug': '研究报告', 'DELETE /api/research/:slug': '研究报告',
  'POST /api/research/:slug/publish': '研究报告', 'POST /api/research/:slug/unpublish': '研究报告',
  'POST /api/tasks': '开任务', 'PUT /api/projects': '项目档案', 'DELETE /api/projects': '项目档案', 'POST /api/projects/describe': '项目档案',
  'POST /api/attachments': '传附件', 'POST /api/pair': '配对握手', 'POST /api/messages': '发消息', 'POST /api/suggest': '灰字续写',
  'POST /api/presence': '在线心跳', 'POST /api/approvals/:id': '回答审批卡', 'POST /api/questions/:id': '回答提问',
  'POST /api/sessions/:id/seen': '已读', 'PUT /api/tasks/:id/seat': '换这一单的 AI', 'PUT /api/tasks/:id/pin': '置顶任务',
  'PUT /api/tasks/:id/cwd': '这一单的目录', 'POST /api/tasks/:id/messages': '给任务发话', 'POST /api/tasks/:id/stop': '停任务',
  'POST /api/tasks/:id/close': '关任务', 'POST /api/tasks/:id/reopen': '重开任务', 'POST /api/tasks/:id/seen': '已读',
  'POST /api/tasks/:id/interrupt': '打断任务', 'POST /api/tasks/:id/undo': '撤销上一轮，是动作不是设置', 'POST /api/tasks/:id/go': '排队的单马上开', 'POST /api/tasks/:id/warm': '打字时提前叫醒任务', 'POST /api/todos/:id/close': '待办',
  'POST /api/outbox/resolve': '跨机任务消息重发或撤回',
  'POST /api/plugins/:name/*': '插件自己的接口', 'DELETE /api/queue/:id': '撤回排队的消息', 'POST /api/queue/:id/now': '排队的消息马上发',
  'POST /api/tasks/:id/live/input': '任务终端', 'POST /api/tasks/:id/live/resize': '任务终端', 'POST /api/tasks/:id/live/paste': '任务终端',
  'POST /api/tasks/:id/keys': '任务终端', 'PUT /api/tasks/:id/later': '任务「稍后看」',
  'POST /api/doctor': '体检，是动作不是设置',
};
// Mac `~/.config/heya/<名字>` 和 iPhone `@AppStorage` 里不是设置的：界面记住的位置、草稿、凭据。
export const LOCAL_NOT_SETTINGS: Readonly<Record<string, string>> = {
  'heya.newTask.choice': '新任务上次选的模型身份', 'heya.newTask.exactEffort': '新任务上次选的模型强度',
  'agreement.json': '同意过许可协议', 'cloud.json': 'Heya 账号凭据', 'drafts.json': '输入框草稿', 'nav-width': '左栏宽度', 'board-width': '子任务看板宽度',
  'side-pane': '右栏开关', 'seat': '新任务上次选的 AI', 'task-sort': '任务排序', 'heya.tasks.sort': '手机上的任务排序', 'credentials': '配对凭据', 'english.json': 'English 练习页自己的设置（功能模块，不在设置页）',
  'heya.fence.outbox': '地点进出的待发队列，不是设置', 'cloud.lastHost': '上次连的主机（连接记忆）', 'widget.snapshot': '小组件的缓存', 'english.source.v1': 'English 练习页的素材进度', 'english.settings.v1': 'English 练习页自己的设置（功能模块，不在设置页）', 'english.lessonOptions.v1': 'English 练习页的难度档和一组几句（功能模块，不在设置页）', 'heya.newTask.effort': '新任务上次选的强度', 'heya.newTask.model': '新任务上次选的模型', 'heya.newTask.modelSeat': '新任务上次选的模型',
  'heya.newTask.seat': '新任务上次选的 AI', 'HeyaPerfLog': '性能日志开关（调试用）', 'english.throwItem': '一起练上次选的道具（功能模块，不在设置页）', 'english.splitExplained': 'English 练习页的拆句说明看过了（界面记忆，不是设置）',
};
// Mac 设置窗口的分页（apps/desktop 里的 tab 常量）对到清单的页；null 是只读的页。
export const MAC_TABS: Readonly<Record<string, SettingPage | null>> = { ais: 'AI', skills: '技能', devices: '设备和账号', permissions: '权限', appearance: '通用', shortcuts: '通用', feedback: '体检和反馈',
  'cloud-users': null, doctor: '体检和反馈' };
// 每一种 App 路由归哪：'setting' 的接口逐条在 SETTINGS[].routes 里，其余是 NOT_SETTINGS 或只读。
// 用 Record<Route, …>：新加一种路由不写这里，tsc 就过不去（验收 5）。
export const ROUTE_KINDS: Readonly<Record<Route, 'setting' | 'read' | 'other'>> = {
  'task-autopilot': 'other', 'autopilot-report': 'other', today: 'read', 'outbox-resolve': 'other',
  'doctor': 'read', 'task-options': 'read', 'switches': 'setting', 'personal': 'setting', 'circle': 'read', 'computers': 'read', 'task-later': 'other', 'circle-profile': 'other', 'circle-prefs': 'other', 'circle-throw': 'other', 'circle-earn': 'other', 'circle-seen': 'other', 'team': 'setting', 'live': 'other', 'highlights': 'read',
  'highlight-dismiss': 'other', 'highlight-recheck': 'other', 'plugins': 'read', 'plugin': 'other', 'suggest': 'other', 'github-daily': 'read', 'toolkit': 'read',
  'outputs': 'read', 'output-file': 'read', 'research': 'read', 'research-start': 'other', 'research-report': 'other', 'research-action': 'other',
  'digest': 'read', 'seat-model': 'setting', 'dispatch-switch': 'setting', 'queue-withdraw': 'other', 'queue-now': 'other', 'task-dirs': 'read',
  'task-lock': 'read', 'sessions': 'read', 'session-detail': 'read', 'session-messages': 'read', 'session-image': 'read', 'session-seen': 'other',
  'task-undo': 'other', 'task-seen': 'other', 'task-pin': 'other', 'seats': 'read', 'seat-local': 'read', 'seat-status': 'read', 'seat-roles': 'setting',
  'seat-switch': 'setting', 'task-start': 'other', 'terminal': 'read', 'memory': 'read', 'memory-card': 'setting', 'pair': 'other', 'me': 'read',
  'history': 'read', 'events': 'read', 'messages': 'other', 'approval': 'other', 'question': 'other', 'pending': 'read', 'status': 'read',
  'tasks': 'read', 'upload': 'other', 'download': 'read', 'task-order-runs': 'read', 'task-detail': 'read', 'task-terminal': 'read', 'task-message': 'other',
  'task-stop': 'other', 'task-close': 'other', 'task-reopen': 'other', 'task-interrupt': 'other', 'task-go': 'other', 'task-warm': 'other', 'task-seat': 'other',
  'task-cwd': 'other', 'todos': 'read', 'todo-close': 'other', 'review': 'read', 'review-search': 'read', 'review-recent': 'read', 'search': 'read',
  'projects': 'other', 'project-describe': 'other', 'relay': 'read', 'cloud-pending': 'setting', 'cloud-users': 'read', 'feedback': 'setting',
  'accounts': 'setting', 'providers': 'setting', 'presence': 'other', 'skills': 'setting',
};

// 危险项派生的守卫规则，排在内核默认规则后面；老板和朋友的会话都生效。
export function settingsGuardRules(items: readonly SettingItem[] = SETTINGS): { id: string; label: string; tool: string; command: string; why: string }[] {
  return items.flatMap(item => (item.danger ?? []).map((danger, index) => ({ id: `setting:${item.id}:${index}`, label: `改设置：${item.label}`,
    tool: '^Bash$', command: danger.command, why: danger.why })));
}

const cell = (text: string) => text.replace(/\|/g, '\\|').replace(/\n/g, ' ');
// 技能里的设置表：朋友版不列只在老板 Mac 上有的项。
export function settingsTable(items: readonly SettingItem[] = SETTINGS, edition: 'friend' | 'owner' = 'friend'): string {
  const rows = items.filter(item => edition === 'owner' || !item.ownerOnly).map(item => {
    const how = [item.command ? `\`${item.command}\`` : '', item.personOnly ? `只能${callName()}做：${item.personOnly}` : '', item.secret ? `密钥：${item.secret}` : '']
      .filter(Boolean).join('<br>');
    const ask = item.danger?.length ? item.danger.map(danger => danger.why).join('；') : '';
    return `| ${cell(item.label)}（${cell(item.where)}） | ${cell(item.says.map(say => `「${say}」`).join(''))} | ${cell(how)} | ${cell(ask ? `会弹卡：${ask}` : '')} |`;
  });
  return [`| 设置项（在哪） | ${callName()}会怎么说 | 怎么改 | 要${callName()}点头 |`, '| --- | --- | --- | --- |', ...rows].join('\n');
}
