# heya 当前怎么运作（索引）

已定决策按领域分在 `docs/design/` 下，本文件只是章节索引。代码和文档里写的「design.md「某节」」按下表找到所在文件。改设计照旧：与已定决策冲突的改动先停下汇报；改了哪个领域就改那个文件，新开一节时在下表里加一行。

历史见 `528cf45:docs/design.md`；来源均指该版本。拆分前的整篇见  拆分之前的提交。

| 文件 | 管什么 |
| --- | --- |
| [`design/merge-queue.md`](design/merge-queue.md) | 合入排队与本机校验 |
| [`design/deploy-releases.md`](design/deploy-releases.md) | 线上目录改为只读版本目录加符号链接、账本自愈、两台迁移（已实现，待评审上线） |
| [`design/core.md`](design/core.md) | 内核：存储、出入站、工具、审批、定时、备份、安全、部署要点 |
| [`design/memory.md`](design/memory.md) | 记忆、复盘与上下文 |
| [`design/discord.md`](design/discord.md) | Discord 与手机入口 |
| [`design/agent.md`](design/agent.md) | 分身模式：会话、hook、守卫、换会话 |
| [`design/native-api.md`](design/native-api.md) | 原生 Anthropic API：聊天任务、工具、审批、停止恢复与用量（待评审上线） |
| [`design/tasks.md`](design/tasks.md) | 后台任务与派单 |
| [`design/autopilot.md`](design/autopilot.md) | 任务自动驾驶：开关、自动放行、验收与日报 |
| [`design/agent-catalog.md`](design/agent-catalog.md) | Agent 名录、派单准入和外接工具接法表 |
| [`design/seats.md`](design/seats.md) | 座位、模型与额度 |
| [`design/app.md`](design/app.md) | Heya App（Mac、iOS）与 App 接口 |
| [`design/relay-service.md`](design/relay-service.md) | 常驻中转进程 ai.heya.relay（ 大改，设计草案） |
| [`design/i18n.md`](design/i18n.md) | Heya 多语言：词条、语言选择、服务端按语言出字、检查与迁移 |
| [`design/triage.md`](design/triage.md) | 事件分流：GitHub issue/PR/CI 失败经 Jev 分类后开单或出审批卡（已实现，未上线） |
| [`design/agy-runner.md`](design/agy-runner.md) | Antigravity CLI（agy）当主 Agent：起会话、钩子与守卫、收尾与故障、额度、引导（设计草案） |

## 章节在哪个文件

- 出站 fetch 固定 HTTP/1.1 → [`design/core.md`](design/core.md)
- iPhone 任务详情导航栏与输入框 → [`design/app.md`](design/app.md)
- 概述 → [`design/core.md`](design/core.md)
- 对老板的概念（2026-10-23 老板决定） → [`design/core.md`](design/core.md)
- 结构与状态目录 → [`design/core.md`](design/core.md)
- 存储与崩溃续跑 → [`design/core.md`](design/core.md)
- 入站 → [`design/core.md`](design/core.md)
- 出站（outbox） → [`design/core.md`](design/core.md)
- 工具与分级 → [`design/core.md`](design/core.md)
- 审批 → [`design/core.md`](design/core.md)
- 定时任务 → [`design/core.md`](design/core.md)
- 备份与清理 → [`design/core.md`](design/core.md)
- 长期记忆（2026-10-16 老板决定，M1：数字分身·记忆） → [`design/memory.md`](design/memory.md)
- 每日工作复盘（2026-10-21 老板决定，2026-10-23 审过） → [`design/memory.md`](design/memory.md)
- 单实例与关闭 → [`design/core.md`](design/core.md)
- 模型与重试 → [`design/core.md`](design/core.md)
- 外部调用 → [`design/core.md`](design/core.md)
- 密钥与安全 → [`design/core.md`](design/core.md#密钥与安全)
- 哪些规则代码拦得住 → [`design/core.md`](design/core.md#哪些规则代码拦得住)
- 部署配置要点 → [`design/core.md`](design/core.md)
- 取舍原则 → [`design/core.md`](design/core.md)
- Discord 频道对话（2026-10-13） → [`design/discord.md`](design/discord.md)
- 老板频道（2026-10-19 老板决定） → [`design/discord.md`](design/discord.md)
- Discord 连接自愈（2026-10-15） → [`design/discord.md`](design/discord.md)
- 入站反应、日志轮转与 token 回退（2026-10-19 老板决定） → [`design/discord.md`](design/discord.md)
- 手机 Palpod 入口（2026-10-15 老板授权；2026-10-21 已移除，只作历史记录） → [`design/discord.md`](design/discord.md)
- 无 USB 手机连接（2026-10-15 老板授权；2026-10-21 已移除，只作历史记录） → [`design/discord.md`](design/discord.md)
- 分身模式（2026-10-20 老板决定） → [`design/agent.md`](design/agent.md)
- 本机专用口与配对只限本机 → [`design/app.md`](design/app.md)
- 入口与只限本机 → [`design/app.md`](design/app.md)
- 自研 App 前端（草，2026-10-23 老板审过；issue） → [`design/app.md`](design/app.md)
- 分工与暂停统一（2026-11-10，，服务端第一段） → [`design/seats.md`](design/seats.md)
- 座位：主会话、任务和派单用同一张表（草并实现第 1–4 步，待老板审和部署） → [`design/seats.md`](design/seats.md)
- Heya 首页（2026-10-27 确定三屏，ios-home 分支，未部署） → [`design/app.md`](design/app.md)
- 等待原因 waitReason（ 契约） → [`design/tasks.md`](design/tasks.md#等待原因-waitreason1372-契约)
- 任务回报不进聊天（2026-10-30 heya） → [`design/tasks.md`](design/tasks.md)
- 任务看得出换了模型、只想不写（2026-10-31 heya） → [`design/tasks.md`](design/tasks.md)
- 任务巡检（； 已关掉） → [`design/tasks.md`](design/tasks.md)
- Discord 上回复任务那一行 → [`design/discord.md`](design/discord.md)
- 任务页回复某一条回报 → [`design/tasks.md`](design/tasks.md)
- Claude 网络断线自动续接 → [`design/agent.md`](design/agent.md)
- Claude 掉登录与额度用完 → [`design/agent.md`](design/agent.md)
- 任务出问题时停下来问（ 第⑥步，老板经 「按你的建议做」，推翻 / 在任务出故障上的适用） → [`design/agent.md`](design/agent.md)
- 额度（2026-10-30 heya） → [`design/seats.md`](design/seats.md)
- 座位开关（2026-10-28 heya  起草并实现，seat-toggle 分支，待老板审） → [`design/seats.md`](design/seats.md)
- 座位选模型（2026-10-30 确定，heya） → [`design/seats.md`](design/seats.md)
- Heya Mac 座位页 → [`design/seats.md`](design/seats.md)
- Heya iOS 座位页与新任务默认派单（2026-10-31 用户要求，heya） → [`design/seats.md`](design/seats.md)
- 派单前检查（2026-10-25 老板决定，magpie-borrow 分支，未部署） → [`design/tasks.md`](design/tasks.md)
- 送出前隐私处理（2026-11-15， 第四步，默认关闭） → [`design/tasks.md`](design/tasks.md)
- 跨机派活（学 Ikaga； 改成开任务去派） → [`design/tasks.md`](design/tasks.md)
- heya 自己排的定时事项（2026-10-24 老板审过） → [`design/tasks.md`](design/tasks.md)
- 浏览器与手机操作的模型复核（2026-10-24 老板审过） → [`design/agent.md`](design/agent.md)
- 消息来源与审批理由（2026-10-26 老板决定，借鉴 cindy，cindy-provenance 分支，未部署） → [`design/agent.md`](design/agent.md)
- Mac 桌面 App（草，老板当天审过） → [`design/app.md`](design/app.md)
- 多会话注意力（2026-10-28 老板决定，当天合入 main） → [`design/agent.md`](design/agent.md)
- 跨项目找上下文（2026-10-29 老板决定先做第 1、2 步） → [`design/memory.md`](design/memory.md)
- 确定过的事（2026-11-02 heya） → [`design/memory.md`](design/memory.md)
- 越用越了解老板 → [`design/memory.md`](design/memory.md)
- 每周反思（） → [`design/memory.md`](design/memory.md)
- 输入框灰字续写（2026-11-02 老板决定，heya） → [`design/app.md`](design/app.md)
- 杂活交给小模型：不带标题的新任务由灰字续写那个小模型当场起标题（2026-11-06 老板决定，heya） → [`design/app.md`](design/app.md)「 方案」
- Mac App 的复盘页（2026-10-29 老板决定，待实现） → [`design/memory.md`](design/memory.md)
- Heya 的 Research 页（2026-10-31 用户要） → [`design/app.md`](design/app.md)
- Heya 的 GitHub 页（2026-11-03 用户要） → [`design/app.md`](design/app.md)
- Heya 的全家桶页（2026-11-04 用户要，，） → [`design/app.md`](design/app.md)
- Heya iPhone 打开任务的真实终端 → [`design/app.md`](design/app.md)
- Heya 朋友版：开箱例子和成果页 → [`design/app.md`](design/app.md)
- 要事页：主聊天换成只放重要信息（， 实现） → [`design/app.md`](design/app.md)
- 会话里看得到派单（2026-10-30 heya  起草，dispatch-view 分支，待老板审） → [`design/seats.md`](design/seats.md)
- 座位优先级与会话入口（2026-10-30） → [`design/seats.md`](design/seats.md)
- 账号（ 阶段 1） → [`design/seats.md`](design/seats.md)
- Heya 账号的产品逻辑：账号是一个人，登录就能用，不在 Mac 上点允许（老板照 Ikaga 定） → [`design/app.md`](design/app.md)「Heya 账号的产品逻辑」
- 有账号才能用 Heya，已登录的 Mac 能批准新设备登录（老板照 Ikaga 定） → [`design/app.md`](design/app.md)「有账号才能用 Heya」
- 锁定任务（；：共享座位也能主导） → [`design/tasks.md`](design/tasks.md)
- Heya 第二步：问你、计划清单、某单做完后 → [`design/tasks.md`](design/tasks.md)
- 换电脑（2026-11-02 老板决定） → [`design/core.md`](design/core.md)
- Heya iOS 照 Mac 改版（2026-11-02，heya） → [`design/app.md`](design/app.md)
- 任务交给主会话的事改成按钮（2026-11-03 heya） → [`design/tasks.md`](design/tasks.md)
- 任务排的定时归任务自己（2026-11-03 heya） → [`design/tasks.md`](design/tasks.md)
- 新建任务自动识别目录 → [`design/tasks.md`](design/tasks.md)
- 同仓库被占时自动开工作树（；线上目录一律开，） → [`design/tasks.md`](design/tasks.md)
- 重新打开已关闭的任务（） → [`design/tasks.md`](design/tasks.md)
- 按单统计花费 → [`design/tasks.md`](design/tasks.md)
- 同一目录同时只让一个任务改 → [`design/tasks.md`](design/tasks.md)
- 派单新流程：先只记不拦（老板认可设计后的第一步） → [`design/tasks.md`](design/tasks.md)
- 录制回放与 CLI 升级检查 → [`design/agent.md`](design/agent.md)
- 通用内核与私有配置（2026-11-03 老板决定， 定、 落地） → [`design/core.md`](design/core.md)
- 飞书群自动回复（、；codex 评审三轮后 11-04 上线，只起草） → [`design/core.md`](design/core.md)
- 功能模块：功能不进 heya 和 Heya 核心 → [`design/app.md`](design/app.md)
- English 原生打字练习 → [`design/app.md`](design/app.md)
- 设置都让 AI 能配 → [`design/app.md`](design/app.md)
- Heya 技能页和技能商店（；高风险） → [`design/app.md`](design/app.md)
- Heya 多语言（2026-11-11 老板决定） → [`design/i18n.md`](design/i18n.md)
- API key 供应商（Heya 自管与跨机同步） → [`design/seats.md`](design/seats.md)
- magpie 适配层（已由  替代）：API key 供应商（依据  需求） → [`design/seats.md`](design/seats.md)
- 事件分流（；已实现，未上线） → [`design/triage.md`](design/triage.md)
- 版本兼容（，旧端基线、主版本和回执） → [`design/computers.md`](design/computers.md)

供应商同步按 `(uid, agent)` 管带 `provider` 的 claude/codex API 账号的停用状态（两台账号名可不同）；`pause-sync` 沿目录账号的 `credential` 查配置，收、发和 `heya computer pauses push` 都跳过这些 `account:` 及其 `model:` 开关，已排队的旧信在发出前也剔除。供应商账号下的模型开关（含强度）只留本机；pi 账号和其余账号、工具、模型仍按名字同步，沿用。去掉 `provider` 后补发跳过期间的当前状态，配置读取失败只暂缓开关信。完整合同见 `docs/spec/providers.md`「两台 Mac 的供应商同步」。

排障先看 [`docs/troubleshooting.md`](troubleshooting.md)。

## 提案

- [双机冷备](proposals/standby.md)
