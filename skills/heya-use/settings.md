# Heya 设置项 → 怎么改

（由 `src/settings/items.ts` 生成，别手改：改了清单跑 `npm run settings -- --update`。）

用户要改 Heya 设置时，先跑 `heya settings` 看现在是什么，再照下表改；改完再跑一次核对，告诉用户改了什么、在设置页哪里能看到（Heya 开着的话一两秒内就变）。
「要用户点头」那一格有字的命令，跑的时候 Heya 会弹卡，等用户点了才执行，不要换写法绕过；「只能用户做」的告诉用户去哪点、点完你再查。
座位、来源、账号的名字不要猜：先 `heya ai list`、`heya account list` 看。

| 设置项（在哪） | 用户会怎么说 | 怎么改 | 要用户点头 |
| --- | --- | --- | --- |
| 菜单和全局快捷键（设置 → 通用 → 快捷键） | 「改新任务快捷键」「换一个叫出 Heya 的按键」「快捷键恢复默认」 | `heya app shortcut list \| heya app shortcut set <id> <按键> \| heya app shortcut reset [<id>]` |  |
| 派单：主导不动手、隐私遮罩、新任务默认开自动驾驶（设置 → 通用 → 派单（这台电脑）；iPhone 设置 → 派单） | 「主导不动手」「隐私遮罩」「新任务默认开自动驾驶」 | `heya handsoff on\|off\|status \| heya privacy-mask on\|off\|status（AI 要你批准才代拨）；自动驾驶默认值由老板在 App 设置里修改` |  |
| 助手名字（设置 → 通用） | 「给 Heya 起个名字」「改助手名字」 | `heya app assistant-name [<名字>]（空字符串恢复 Heya，只改这台 Mac 的消息署名）` |  |
| 我的做事习惯（设置 → 通用） | 「以后都这样做」 | `heya habits show \| add <一句> \| rm <第几条> \| set -` | 会弹卡：删除或替换已记下的做事习惯 |
| 怎么称呼你（设置 → 通用） | 「换个称呼」 | 只能用户做：在设置中填写称呼；留空恢复默认 |  |
| 看现在的设置（设置各页） | 「现在是怎么设置的」「谁在检查我的代码」 | `heya settings [--json]` |  |
| GitHub 事件值班电脑（命令行） | 「换 GitHub 值班电脑」 | `heya triage duty <电脑名>` | 会弹卡：更换接收和处理 GitHub 事件的电脑 |
| 允许 AI 把活转给别的 AI（设置 → AI → 现在是这样分的） | 「先别转给别的 AI」「让 AI 互相帮忙」 | `heya dispatch on \| heya dispatch off [--for midnight\|2h\|forever]` |  |
| 某类活先交给谁（换一个）（设置 → AI → 现在是这样分的） | 「检查换一家 AI」「写代码交给 Codex」 | `heya team first write\|review\|draft <座位>` |  |
| 底线：写的代码换一家公司的 AI 检查（设置 → AI → 怎么分活） | 「检查要换一家公司的 AI」 | `heya team guard cross-vendor-review on\|off` | 会弹卡：关掉这条底线后，代码可能由同一家的 AI 检查 |
| 我的规则（某类活交给谁、不行再谁）（设置 → AI → 高级 → 我的规则） | 「以后前端都交给 Claude」「删掉那条规则」 | `heya team rules [--json] \| heya team rule add <种类> write\|review\|draft <座位>… \| heya team rule set <编号> <座位>… \| heya team rule rm <编号>` |  |
| 来源开关、模型开关（暂停）（设置 → AI → 我的 AI） | 「先别用这个 AI」「把 Codex 打开」 | `heya ai pause\|resume <来源或座位>（也可 heya seat off\|on <座位>）` |  |
| 模型和思考强度（设置 → AI → 我的 AI → 换模型） | 「换个更强的模型」「思考强度调高」 | `heya ai model <座位> <模型> [<强度>]（可选的模型见 heya ai list）` |  |
| 用作聊天（设置 → AI → 我的 AI） | 「聊天换成 Codex」 | `heya ai chat <座位>（等这一轮结束后换）` |  |
| 自动驾驶日报时间（配置文件 app.autopilot.reportAt（缺省 21:00）） | 「改自动驾驶日报时间」 | 只能用户做：在配置文件中填写 HH:MM |  |
| 换话题时自动分出子任务（配置文件 app.taskTopicRouting.enabled（缺省关闭）） | 「换个话题就另开子任务」 | 只能用户做：在 daemon 配置里改 enabled，重启后生效 |  |
| 让另一家做完把关（设置 → AI → Agent → 分工上方） | 「让另一家把关」「不用这条把关建议」 | 只能用户做：本机 Heya 中点「好」或「不用」 |  |
| 起标题、判活类、写规则草稿的小模型（没有界面（加中转站时填写的模型会被自动用上）） | 「任务标题怎么不自动起」「用一句话加规则用不了」 | `heya ai small-model auto\|off\|<账号>（daemon 空闲时自动重启后生效）` |  |
| 添加来源、改名、重新登录、删除（设置 → AI → ＋ 添加来源，来源的「管理」） | 「帮我加个模型」「加一个中转站」「把 Claude 订阅加进来」「删掉这个账号」 | `heya account list \| add <名字> api --agent claude\|codex\|pi --base-url <地址> --small-model <模型> [--label <叫法>] --key-dialog \| add <名字> chatgpt\|claude [--local] \| login <名字> \| rename <名字> <叫法> \| remove <名字>`<br>密钥：密钥不经过你：用 --key-dialog，这台 Mac 屏幕上会弹出输入框让用户自己填；用户不在 Mac 前就请他在设置 → AI → 填 API 密钥添加中转站里填。订阅登录是用户在浏览器里自己登。 | 会弹卡：会删掉或登出这个 AI 账号，正在用它的座位就用不了了 |
| 填 API key 的供应商（存在本机钥匙串里）：添加、换密钥、拉模型、用在哪些 Agent、停用、删除（设置 → AI → 供应商） | 「加一个 DeepSeek 的 key」「换一下这个密钥」「这个 key 也给 Codex 用」 | `heya provider migrate（重试旧供应商迁移）；其余在设置 → AI → 供应商里操作`<br>密钥：密钥不经过你：请用户在设置 → AI → 供应商里自己填，Heya 把它存进本机钥匙串。 |  |
| 批准新设备、移除账号里的设备（设置 → 设备和账号 → Heya 账号、我的设备） | 「让我的新手机连上」「把旧手机移掉」 | `heya app cloud status \| heya app cloud allow <设备> \| heya app cloud remove <设备>` | 会弹卡：会让一台设备能用或不能再用你的 Heya，或让这台退出 Heya 账号 |
| 撤销配对过的设备（设置 → 设备和账号） | 「撤销那台设备」 | `heya app devices \| heya app revoke <设备>` | 会弹卡：撤销后这台设备再也连不上，要重新配对 |
| Heya 账号登录、退出（设置 → 设备和账号 → Heya 账号） | 「退出 Heya 账号」 | 只能用户做：登录要用户输密码或在浏览器里点；退出会断开这台 Mac，让用户自己点 |  |
| 这台的连接：改走中转 / 切回原路、解除配对（设置 → 设备和账号 → 这台的连接 → 高级） | 「连不上了」 | 只能用户做：是这台 Mac 上 Heya 自己的连接，改了可能断开；连不上时先查原因，再请用户点 |  |
| 完全磁盘访问、屏幕录制、辅助功能（设置 → 权限） | 「Heya 读不了我的文件」「截不了屏」 | `heya privacy [--json] \| heya privacy open full-disk\|screen\|accessibility`<br>只能用户做：macOS 只让用户自己在系统设置里打勾；命令只查现状、打开那一页，打完勾再查一遍 |  |
| 跟随系统 / 亮色 / 暗色，配色（设置 → 通用） | 「换成暗色」「换个蓝色主题」 | `heya app theme [warm\|indigo\|mist\|slate\|mono\|orchestra\|purplegold\|pumpkin\|potion\|bloodmoon\|abyss\|christmas] [--mode system\|light\|dark]（后六套始终深色）（这台 Mac 的 Heya，当场换）` |  |
| 语言：跟随 macOS / 简体中文 / English（设置 → 通用 → 语言） | 「Heya 换成英文」「界面用中文」「语言跟系统走」 | `heya app language [system\|zh-Hans\|en]（这台 Mac 的 Heya，当场换）` |  |
| 任务页：显示 Open in Terminal（设置 → 通用 → 任务页） | 「任务页加个在终端打开的按钮」「把 Open in Terminal 藏起来」 | `heya app task-page open-in-terminal show\|hide（这台 Mac 的 Heya，当场换）` |  |
| 崩溃报告自动发给作者（设置 → 体检和反馈） | 「崩溃了自动发报告」「别发崩溃报告」 | `heya app crash-reports on\|off\|ask` | 会弹卡：打开后 Heya 崩溃时会自动把报告发给作者，不再问你 |
| 给作者写反馈（设置 → 体检和反馈） | 「Heya 这里不好用，告诉作者」「反馈一下」「这是 bug 吧」「要是能……就好了」 | `heya feedback draft --what <哪里不好> [--quote <原话>] [--task <编号>]（只起草，发不发由人点）` |  |
| 记忆（iPhone 设置 → 记忆） | 「记住我不吃辣」「忘掉那条」 | `heya memory add\|edit\|archive\|search …` |  |
| 手机的主题、语言、地点（家、办公室）（iPhone 设置 → 主题、语言、地点） | 「手机换暗色」「手机换成英文」「把这里设成家」 | 只能用户做：存在手机上；地点要用手机当时的位置，请用户在手机上点 |  |
| 新消息提醒（震动、声音）（iPhone 设置 → 新消息提醒） | 「手机来新消息别震了」「任务页来回复响一声」 | 只能用户做：存在手机上，请用户在手机上点开关 |  |
| 看装了哪些技能、商店里有什么（设置 → 技能） | 「我有哪些技能」「商店里有什么技能」 | `heya skills [--json] \| heya skills refresh` |  |
| 安装、导入、更新技能（设置 → 技能 → 精选 / 在用 → 添加技能） | 「装一下那个体检技能」「把这个 GitHub 上的技能装进来」「技能有新版就更新」 | `heya skills add <商店里的名字\|文件夹\|GitHub 链接> \| heya skills update [<名字>\|--all] \| heya skills apply <预览编号> [--confirm …]（add 说要用户点头时，把它列的内容告诉用户再跑 apply）` | 会弹卡：这个技能带程序文件、不是商店里的，或会盖掉用户自己加的、改过的同名技能；装上后以后每个任务的 AI 都可能照它说的做 |
| 技能开关（设置 → 技能） | 「先别用那个技能」「把它打开」 | `heya skills on\|off <名字>` |  |
| 给 Heya 用别的程序里的技能，或收回（设置 → 技能 → 这台电脑上还有…） | 「Claude Code 里那个技能也给 Heya 用」「别让 Heya 用那个技能了」 | `heya skills borrow\|unborrow <名字>` |  |
| 卸载 / 删除技能（设置 → 技能 → 在用 → 该行 ⋯） | 「把那个技能卸了」 | `heya skills remove <名字>（留在回收处一周）` |  |
