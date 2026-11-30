# 消息通道

## 模块与入口

| 位置 | 作用 |
| --- | --- |
| `src/relay/` | 常驻中转进程 `heya relay`（`ai.heya.relay`，设计 `docs/design/relay-service.md`）：`service.ts`（本体）、`links.ts`（v1 和云账号各节点的连接，relay.json、cloud.json 变了重连）、`owner.ts`（`relay.lock`、`relay-service.json` 状态、代码指纹）、`roster-file.ts`（名单文件）、`settings.ts`（只读 config.json 的 app 段）、`install.ts`（daemon 装上、按指纹重启它） |
| `src/feishu/` | 飞书群自动回复：`lark.ts`（lark-cli：事件流、按位置拉群消息、以机器人回复）、`judge.ts`（只读的无头 Claude 判断和改稿，只出 JSON）、`watch.ts`（daemon 每秒 tick：筛、判、建审批卡、用户批后发、走查反馈交任务，老板接话和暂停的规则）、`state.ts`（`$HEYA_HOME/feishu/` 的暂停开关和状态、`logs/feishu.jsonl`）、`guard.ts`（：分身发到项目群的项目消息免审批，hook-server 调它）、`images.ts`、`crop.ts`、`delivery.ts`（附图校验、裁剪和投递）、`cli.ts`（`heya feishu pause\|resume\|status\|log\|try\|crop`）。项目群和 `askChats` 的任务发信获放行后由监听登记，匹配回复在安静期后带外部数据标记回原任务；群里的确认短句独立免批。 |

- 飞书机器人（lark-cli）：私有配置的 `feishu-send` 守卫拦发送、回复、转发等写操作，默认出卡；读消息、订阅事件不拦。项目群的单条机器人纯文字命令仅在只命中这一条守卫规则、未暂停、无疑似密钥、`autoSend` 开启且复核为项目工作时免批。`askChats` 和未开启 `autoSend` 的项目群，确认短句能否免批另查 @ 对象和标签（标签为空或与该人的已知名字相符）；确认短句即使出卡获批也不登记。任务获准发非确认短句后由监听登记等待（`--text`、`--content` 的 text／post 富文本和 `--markdown` 都认，post 的 at 标签算 @，；每条命令最多 5 人，`feishu.waitMs` 默认 24 小时），匹配回复回原任务，项目群中命中等待的消息（含因上限省略的回复）跳过自动判断，暂停期间也照常投递；所有等待的待送正文合计至多 400,000 个 UTF-16 单元，期满满 1 小时后即使读群或投递失败也撤销。`askChats` 的其余同事消息不判不回；老板 @ 助手仍按群的 `cwd` 交给任务。改群另有 `feishu-chat-admin`，不放开。
- 飞书附图：项目原型目录和本群下载目录中的本地图可作为回复证据，校验格式、字节数和 SHA-256。文字先发，图片再分别回复同一条消息。审批附图绑定文件内容，变化则整条作废。任务守卫另允许群的工作目录，只有开启 `autoSend` 的项目群、本地相对路径图片通过检查且未暂停时才放行单条图片回复。

- 教训和每周反思（见 `docs/agent-notes.md`「规矩和拦截对照」「每周反思」）：反复踩的坑在 `src/agent/lessons.ts` 当场拦，每条在 `test/agent-lessons.test.ts` 里有当初真犯的那条命令；对照表列出每条规矩靠什么拦，测试核对它列全了每个拦截 id。`heya reflect [--days N]`（`src/agent/reflect.ts`）只收不改：本周用户原话（去掉按钮和「按你的建议做」，按会话分组、带纠正说法的标 ★）、标了「纠正」的记忆卡、拦截命中和放行；访问同 `heya history`。主会话用 `heya schedule add --weekly 'Sat 09:00'` 每周跑一次，分「采纳 / 不采纳 / 待办」交用户批。定时规则多了 `{"weekly":"Sat HH:MM"}`（`src/agent/schedules.ts`）。

- Discord 上回复任务那一行（见 design.md 同名一节）：老板引用回复的是 heya 对任务回报的那一行（`Store.quotedMessage` 按 outbox 的 `platformId` 找到它和 out 事件的 `tasks`），只讲一个、还开着的任务时，`AgentRouter.answer()` 的 `toTask` 用 `sendAgentTask` 把老板的话连同 heya 那条回复的全文交给任务，回「✅ 已交给 #N 标题」，in 事件 `handled: "task"`；其余引用回复进主会话时附「[老板引用]」和被引用原文（`provenance.ts` 的 `quoteLines`），引用任务那一行的话不当别的提问的回答。

- 配了 `feishu`，daemon 为 `feishu.projects` 的每个项目群独立按位置拉群、判断本群的事实／用户确认／走查反馈／不回（见 design.md「飞书群自动回复」），走查反馈交给任务；其余由 daemon 按审批或 `autoSend` 发，老板接话的题不接。总开关用 `heya feishu pause|resume` 或私聊机器人「暂停」「恢复」；日志 `logs/feishu.jsonl`。
