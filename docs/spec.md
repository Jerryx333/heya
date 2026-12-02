# heya 规格总纲

heya 是常开 Mac 上的个人助手后台。Heya 和 Discord 提供对话入口。后台运行定时和后台任务，调用本机 CLI，危险动作须审批，崩溃或重启后续跑。主要运行方式由 herdr-core 托管 Claude Code 或 Codex 交互会话，轻量模式用 pi-ai 和白名单外部命令。

## 用语

用户看到一个助手 Heya。常驻对话在界面写 Main chat，代码称主会话。任务各有任务会话，Sessions 指用户自己开的只读会话。座位是可配置工具、模型、思考档位和读写权限的干活位置，Agent 是界面上对干活助手的称呼。

## 模块与入口

| 入口或目录 | 职责 |
| --- | --- |
| `bin/heya`、`src/cli.ts` | 命令行 |
| `src/daemon/`、`src/core/`、`src/store/` | 后台、模型内核、状态存储 |
| `bin/heya-hook`、`src/agent/` | 分身、会话、任务和守卫 |
| `src/channels/`、`src/outbox/` | 入站入口与出站投递 |
| `src/team/`、`src/seats/`、`src/providers/` | 分工、座位和供应商 |
| [Mac](../apps/desktop/docs/spec.md)、[iOS](../apps/ios/docs/spec.md) | Heya 客户端 |

## 代码约定和验收

Node ≥ 22.19，TypeScript 只用可擦除语法，相对导入带 `.ts` 后缀，依赖锁精确版本。测试离线，`HEYA_HOME` 指向临时目录，密钥不进输出。按 [AGENTS.md](../AGENTS.md) 用部署版本跑 `npm run typecheck` 和派单要求的 `npm test`。架构和约定变化同步更新对应分册，已定决策查 [设计索引](design.md)。

Heya 任务分组按近 30 分钟的活动证据判断，「需要你」的每种原因都有可点动作。见[任务生命周期规格](spec/tasks.md)。

## 桌面版试用与激活

桌面版注册时可填激活码。客户端在云会话里保存最近读到的试用截止时间和激活状态，启动时用缓存判断是否到期，离线也生效。旧节点缺少试用和激活字段时沿用该账号的缓存，无缓存的会话沿用原登录流程。到期后主窗口显示激活页，激活后保留会话和配对。账号页和所有用户页共用倒计时文案，满 24 小时按天向上取整，其余按小时向上取整。所有用户页读不到管理员账号数据时省略试用状态。管理员账号接口允许删除的行提供二次确认入口，删除后立即从桌面名单移除并刷新。详见[连接与账号规格](../apps/desktop/docs/spec/connection.md)。

## 分册索引

- [core.md](spec/core.md) — 内核与仓库约定。改 CLI、存储、投递、安全、测试与提交检查时读
- [operations.md](spec/operations.md) — 后台运维与录制回放。改重启窗口、更新、故障处理和 CLI 回放验收时读
- [agent.md](spec/agent.md) — 分身与会话。改启动、送达、会话恢复、任务每轮检查或原生 API 时读
- [tasks.md](spec/tasks.md) — 任务生命周期。改发送、回报、任务状态、计划与定时时读
- [dispatch.md](spec/dispatch.md) — 派单与工作单。改准入、派单可靠性、风险分级、隐私或工作单时读
- [seats.md](spec/seats.md) — 座位、分工与模型。改 Agent 名录、选择器、额度与运行表时读
- [providers.md](spec/providers.md) — API 供应商。改接入、去重和跨机同步时读
- [computers.md](spec/computers.md) — 跨机任务与成果。改跨机启动、状态、切模型与文件借用时读
- [app.md](spec/app.md) — Heya 服务端与界面合同。改 App 通道、搜索、要事、通知、附件和插件时读
- [english.md](spec/english.md) — English 与同伴。改练习、课程、同伴和插件调用时读
- [memory.md](spec/memory.md) — 记忆与工作记录。改私密复盘和项目档案时读
- [channels.md](spec/channels.md) — 消息通道。改飞书或 Discord 时读
- [triage.md](spec/triage.md) — 事件分流。改 GitHub 事件分类、审批和开单时读
- [Mac 安装包发布](release-mac.md) — Apple 芯片安装包构建、签名、公证与 GitHub Release 草稿。

Heya 的守卫审批可在工具调用结束后继续待批，按逻辑会话、目录和工具语义参数一次性放行。见 [分身与会话](spec/agent.md#heya-审批)。
