# 设置与 Agent

- 设置页（起首页只剩 Agent、设备两行）：Agent 行摘要写来源数/暂停数，设备行写主机；其余入口为「关于你」、记忆、主聊天终端、主题、语言、地点、新消息提醒、重新开始、完整记录、版本；底栏「设置」。「分工」单独入口已并进 Agent 页。主文字 16pt，副文字 13pt Palette.ink2、lineLimit(1)，footer 一句 13pt；状态用右侧细边框小标签。
- 派单规则（ 起从新 Agent 页的「派单规则」进，`AgentDispatchView`）：转活开关（允许 Agent 把活转给别的 Agent）、关掉后的关闭时长；底线独立成组。已删掉了「挑 Agent 时更看重」的偏好控件和三档说明；入口副标题显示规则条数。规则一行标题/顺序和次数，点行打开 `TeamRuleSheet`，左滑删除（禁用全滑直接执行，删除先确认）；一句话起草/编辑/确认流程保留，捕获 revision、409 关旧编辑器并刷新。不做规则先后排序。最近分工先三条，每条一行（`SettingsPresentation.recent`，只写和默认分工不同的原因），查看全部推入 `TeamRecentView`，点条目可读各用途和原因。默认分工和备用改在新 Agent 页的「分工」里选；不再有单独的「改成让 Heya 自己挑」。
- 账号详情（ 起从新 Agent 页每个工具的账号行「来源设置」进，`AISourceView`，不再有独立旧版入口）：额度按来源 id `agent/account` 配；模型列表（用在 / 最近）、页底改名/删除、本机 Codex/Claude 终端登录/登出按 `/api/accounts` 的 `name` 配，后台在账号行给的 `credential` 必须两边非空且相等才显示，没有凭据的账号（本机登录、免费）不显示改名、删除、终端提示和描述，也不按名字猜。删除原因只在点后弹窗；可删除才确认。`AIModelView`：左标题右值的模型/思考菜单、用在、最近；来源暂停禁用菜单并显示一句 footer。来源暂停和模型暂停已由新 Agent 页的账号、模型开关负责，这里不再重复。添加来源在新 Agent 页底；聊天用的 Agent 座位和思考档位仍从完整记录右上角的座位名打开 `MainSeatSheet`。
- 手机中转站：AI → 添加来源 →「填 API 密钥添加中转站」（`AIAddAPIView`），给谁用（Claude Code/Codex）、地址、SecureField 密钥、必填模型和可选叫法；文案沿用 Mac，按钮「添加」（本接口只保存，不试连接）。`APIAccountForm` 只在内存保留输入，发送时清空密钥，成功后返回并刷新，失败保留其它字段，重新输入密钥重试；离开页也清空，不进 UserDefaults/日志，不显示服务器的任意错误原文。请求 `{kind:"api",agent,baseUrl,smallModel,key,label?}` 使用原签名 API；pending/revoked/账号锁照旧挡；密钥只在 Mac 的 0600 文件中保存、不回显。

- 数据层：`Core/API/TeamSettings.swift` 和 `TeamSettingsModel` 的快照、串行写入、失败保留旧数据及版本保护不变；`AIAccounts.swift` / `AIAccountsModel` 管来源操作，新增 API 请求构造器。`SettingsPresentation` 只负责剩余摘要/标签/设备图标，`AccountRemovalPrompt` 管点后删除提示。测试 `TeamSettingsTests`、`AISettingsTests`、`SettingsPresentationTests`、`APIAccountFormTests`；演示 `-HeyaDesignDemo team|dispatch|devices|ai-source|ai-model|ai-add-api`（`DesignDemoSettings.swift`，虚构来源和设备）。

## 本机称呼和习惯

设置 → 关于你，使用 `PersonalSettingsView`（单行称呼、多行习惯、4000 Unicode 码点计数），文字为 `L.personal`；`Core/API/PersonalSettings.swift` 走签名 GET/PUT `/api/settings/call-name`、`/api/settings/habits`。数据保存在当前连接的 Mac，两个字段分开保存；称呼留空恢复默认用户，补充习惯不放宽安全规则。读写中禁编辑，错误保留草稿，读取失败重试；新生成说明采用保存值，已有模型会话/记录不改写。

评审修复：关于你每次进入重读，习惯 PUT 带 base（GET 文本 sha256）；409 后保留草稿、只更新 base 并提示「习惯刚被改过，草稿已保留，请核对后再保存」。超 4000 码点计数变红并说明需删短。称呼去首尾空白，失败区分过长、非法字符、保留词；callNameManaged 时只读并显示「这台电脑的称呼在私有配置里设」。坏 habits.md 只影响习惯区，可点「清空重写」；服务端 reset:true 先备份旧文件再写空文件。离线接口回归：Tests/PersonalSettingsTests.swift；编译不启动模拟器。

第四轮：关于你保存与清空重写使用 PUT 的返回值更新 text/base（称呼使用返回的 callName），不再用额外 GET 判定保存是否成功；`PersonalSaveResult` 持有成功结果并按当前语言给出对应保存提示。409 刷新 base、保留草稿的流程不变。

## 新 Agent 页

设置 → Agent 改为进入 `App/Views/AgentsView.swift`；主 Agent、改东西、做完把关、查资料四行按 labels 展示，系统菜单选首选，备用折叠增删排序，自己做清空并隐藏备用。每个工具一行（右侧开关），点进账号及模型；工具、账号标题旁、每个模型行各有开关，账号副标题只写费用类型，不再区分能否碰隐私；工具关了下面全部禁用，账号关了它的模型禁用。每个模型一行，默认模型标「默认模型」，可选推理强度并成一行小字，单独暂停的档只在那行灰掉；`allowDefaultEffort` 不另列默认强度项。安装/登录均未知时省略（仅一项已知时另一项照 Mac 标「未核实」）。页底有「派单规则」子页（`AgentDispatchView`）和「添加来源」（`AIAccountAdd`）；工具页每个账号有「来源设置」进账号详情（不再有旧版入口和设置 → 分工入口）。账号行的 `credential`（后台在 `/app/agents` 的 `accounts[]` 里给，值等于 `/api/accounts` 的 `name`）只用于账号级动作：改名、删除、终端登录提示、描述；额度仍按来源 id `agent/account` 配；没有 `credential` 时不显示这些动作。`/app/team` 读失败时「派单规则」入口仍在，摘要显示读错误并可重试，不再一直「加载中」。

`Core/API/Agents.swift` 承接 `/app/agents` 和 `/app/agents/team`（合同见根目录 docs/app-api.md），`Core/Chat/AgentsModel.swift` 串行加载/保存，只发改动字段和字符串 rev；PUT 成功整页替换，409 重新 GET 成功后提示重改，400/422 原文，GET 404 显示升级提示和重试。无后台、Mac 或旧接口修改。**升级顺序**：新后台的 `GET /app/team` 不再有 `preference`，旧 iPhone 把它当必填字段会解码失败；后台和 iPhone 必须同一轮上线。新 iPhone 连旧后台只是多一个不认识的字段，照常可用。`Core/L10n/Texts/AgentsText.swift` 的中英文照 Mac；`App/DesignDemoAgents.swift` 提供普通、单工具及旧后台离线演示，测试 `Tests/AgentsTests.swift`。点法见功能地图「新 Agent 页」。

- Agent 模型强度：模型的 `allowDefaultEffort: true` 表示菜单同时保留未指定强度的组合；与 `efforts` 中的明确档位并列，不把旧选择自动换成某档。
