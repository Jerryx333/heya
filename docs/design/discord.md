# heya 设计：Discord 与手机入口

按领域从 `docs/design.md` 拆出（2026-11-04），内容原样搬来；章节索引在 `docs/design.md`。

## Discord 频道对话（2026-10-13）

- 白名单非空时订阅 Guilds、GuildMessages、MessageContent；后者须在 Discord 开发者后台开启。仅支持普通服务器文字频道。
- 每个频道创建独立 ownerless conversation，不从私聊 fork；`heya.db` 的 `discord-conversations` metadata 持久化频道与会话 ID。启动先恢复映射再接收消息；映射丢失指向或重复时启动失败，不能改投私聊。
- 私聊和定时任务仍使用 root。出站目的地由会话映射决定：DM 为老板 ID，频道为 `channel:<id>`；发送端再次检查当前白名单，禁用所有 mentions。移除频道不删除历史，重新加入恢复；旧回复仍指向原频道，白名单移除后发送失败，不回落 DM。
- danger 工具审批保持老板 DM，使用全局工具调用 ID 与参数摘要绑定。频道沿用老板现有工具权限，但 instructions 明示共享可见性，私人资料请求转私聊；这是历史隔离，不是独立的工具数据沙箱。

## 老板频道（2026-10-19 老板决定）

- 专用频道与私聊共享上下文和长期记忆。定时任务回复也可发到专用频道。
- 配置：`discord.homeChannelId` 可选字符串，须为频道 snowflake 且包含在 `allowedChannelIds` 中，否则 `Invalid config: discord.homeChannelId...`（不带出其他配置值）。配置后该频道称「老板频道」。
- 路由：老板在老板频道的消息与私聊一样投到 root（同一上下文、同一记忆段、同一工具权限）。不为老板频道创建共享频道会话，也不拼「共享频道」提示；`discord-conversations` 里若已有该频道的旧映射，保留不删、不再路由。其他白名单频道行为不变。`allowMessage` 不变：老板频道消息仍须作者是老板、频道在白名单。
- 出口：投到 root 的每个 Discord / cron 请求，在 durable submit **之前**先把出口写入 `heya.db` 新表 `request_destinations(requestId TEXT PRIMARY KEY, destination TEXT NOT NULL)`（`INSERT OR REPLACE`，幂等）：私聊为老板 ID，老板频道为 `channel:<id>`，cron 为老板频道（已配置）否则老板 ID。`reconcile` 对 root 的回复与失败提示用记录的出口，缺失时回退老板 ID（升级前已提交未回复的请求）。companion（`sample-audio:`）分流不变。崩溃顺序：出口先落盘，再 submit，再记 `accepted_requests`；多余的出口行无害，不参与去重。
- 审批：保持老板私聊不变，Discord send 仍拒绝非 DM 的 `approvalId`；老板频道里触发 danger 工具时按钮出现在私聊。分身审批随当前出口发送，轻量模式仍按本条。配置只能确认频道在白名单，不能证明只有老板能看，频道成员由老板自己管理。
- 不改：`heya status`、companion、备份、记忆渲染。

## Discord 连接自愈（2026-10-15）

- 起因：2026-10-14 daemon 内 discord.js 连接持续报错约 20 小时未恢复，进程仍 running、`status` 无异常，期间两条老板私聊未入库；手动 kickstart 后立即恢复。
- 健康判定：`ready`（ClientReady）、ShardReady、ShardResume 视为已连接；`error` / `disconnect` 时若当前已连接，记下断连起点。断连持续 `DISCORD_RECONNECT_DEADLINE_MS` = 300000（5 分钟）仍未重新连上，`receive` 抛出 `ChannelFatalError('Discord connection lost; restarting')`，daemon 写 `lastError` 后以非零码退出，由 launchd（KeepAlive SuccessfulExit=false，间隔 ≥ 10 秒）拉起。认证失败同样用 `ChannelFatalError`，`lastError` 写其提示原文；其他异常仍写 `Daemon operation failed`。
- 状态：连接状态变化时写 `heya.db` metadata `discord` = `{connected, since}`（ISO 时间），只在变化时写。`heya status --json` 增加 `discord` 字段，daemon 未运行时为 `null`。
- 日志：Discord 通道日志行前加 ISO 时间戳。连接错误附安全类别（错误的 `code`，否则 `name`，只取 `[A-Za-z0-9_]{1,40}`，都不符合写 `unknown`），不含 message；每 60 秒窗口最多一行，下一行附上被抑制的条数。
- 不补拉断线期间的私聊历史（仍只收实时事件，见入站规则）；断线期间消息会丢，老板需重发。

## 入站反应、日志轮转与 token 回退（2026-10-19 老板决定）

- 起因：2026-10-17T05:14Z 断网后 daemon 按自愈设计退出，launchd 拉起时 Bitwarden 已锁，`tokenCommand`（bwu）每约 10 秒失败一次，停机约 44 小时、`daemon.err.log` 刷出上万行；两份 launchd 日志从不轮转。老板另希望发出的消息有「已收到」的可见反馈。
- 入站反应：Discord 消息通过 `allowMessage` 且推入内存入站队列（`src/channels/discord/index.ts` 的 `queue.push`）后，立即异步给该消息加 👀 反应（写死，不进配置），不等待、不阻塞入队；回复发出后不撤、不改。入队的消息都是老板消息（守卫只放老板），故只有老板消息会被加。`DiscordClient` 新增 `react(channelId, messageId, emoji)`；适配器用 `client.channels.fetch` + `messages.react` 实现，私聊也要能反应，所以 `message` 事件多带一个可选的第二参数「原始频道 ID」（`m.channelId`，私聊也有），不放进 `InboundMessage`、不进库。失败（含 429、缺权限）只记一行固定文本 `Discord reaction failed`，每 60 秒窗口最多一行，下一行附被抑制条数；不影响入队与回复，不重试。服务器频道需给机器人「添加反应」「读取消息历史」权限（老板在 Discord 设置）；私聊无需额外权限。
- 日志轮转：`$HEYA_HOME/logs/daemon.out.log`、`daemon.err.log` 超过 5 MiB（写死）时原地只保留末尾 1 MiB：以 `r+` 打开同一文件，读出末尾 1 MiB 并从其中第一个换行之后开始（不留半行），`ftruncate` 到 0 后从偏移 0 写回，首行写 `[<ISO 时间>] heya: log rotated, kept last <N> bytes`。不 rename、不换 inode（launchd 持有的 fd 以追加方式写，截断后续写落在新末尾）；读与截断之间并发写入的少量行可能丢失，接受。文件不存在跳过。调用点两处：daemon 启动最早处（读配置后、解析 token 前）一次；每日清理里与「手动备份清理」同一 finally 段、同样频率（只 stat 两个文件，幂等），独立 try，失败只记 `Log rotation failed`，不影响备份与记录清理。日志路径由一个共享函数给出，launchd plist 的 `StandardOutPath` / `StandardErrorPath` 也改用它。
- token 回退：`discord.tokenFallbackCommand` 可选 argv 数组（校验同 `tokenCommand`：非空、元素为字符串且无 `\0`），可与 `tokenEnv` 或 `tokenCommand` 任一搭配；主来源失败（命令失败、超时、输出为空，或环境变量为空）时执行回退命令，执行参数同主命令（10 秒超时、SIGKILL、1 MiB 上限）。两者都失败时错误为 `Discord token unavailable: command <主命令 basename>; fallback <回退命令 basename>`（环境变量来源写 `environment <名字>`），不含 stdout/stderr。回退成功的值同样 `rememberSecret`。example-mac-a 回退为登录钥匙串 `["security","find-generic-password","-s","heya-discord","-w"]`；钥匙串副本由老板在本机终端手动维护，heya 不写钥匙串。模型密钥不加回退。
- token 失败退避：daemon 解析 Discord token 改为进程内重试，不再失败即退出：主来源与回退都失败后等待 10、20、40 秒，之后每 60 秒一次，直到成功。重试发生在加锁之前，`heya status` 显示 `running:false`（如实：daemon 尚未运行）；此阶段不装 SIGTERM 处理，`launchd bootout` / Ctrl-C 按默认行为立即退出。日志：首次失败立即一行；之后每 60 秒窗口最多一行，附 `(retrying; <n> suppressed)`；成功后一行 `Discord token recovered after <n> failures`；以上行前加 ISO 时间戳。等待与时钟可注入以便测试。认证失败（4004 等）与模型密钥失败仍按原设计非零退出，不在本次范围。
- 不改：守卫规则、老板频道路由、审批只发私聊、`heya status` 字段。

## 手机 Palpod 入口（2026-10-15 老板授权）

- 2026-10-21 老板决定移除，手机入口以后由自研 App（issue）接手；本节和下一节只作历史记录，代码、`docs/companion.md` 和配网脚本已删除，见「分身模式」第四期。
- 手机成为同一个 Heya 的文字交互终端，复用 root 老板上下文和工具，ESP32 只作硬件扩展。可选 companion 服务由唯一 daemon 持有，不另开 Harness；与原 Discord 入口并存。
- USB 上的回环 HTTPS + AndroidKeyStore 请求签名 + USB 公钥/证书配对。手机请求以 `sample-audio:` 标识，独立持久化输入与结果，绝不投到 Discord outbox；danger 审批仍走原 Discord 老板私聊。详细使用、认证、幂等与边界原在 `docs/companion.md`（已删除，见 git 历史）。

## 无 USB 手机连接（2026-10-15 老板授权）

手机日常直接经同网段 Wi-Fi HTTPS 连接 Mac 的局域网 IP（或可解析的 `.local` 主机名）。LAN 显式启用双栈监听 `::`（所有接口）；默认配置仍回环。TLS RSA 身份存 macOS Keychain，手机配对公钥 pin +主机名+有效期验证，重启换证书不换身份。手机签名与审批保持原规则。无线 ADB 仅安装/调试/首次配对，关闭后对话继续；不使用旧式 TCP 5555，不开放无签名接口。

## Discord 上回复任务那一行（2026-11-02）

- 起因：主会话回复任务回报时 Discord 只收一行「#N 标题：第一句」（见「任务回报不进聊天」）。老板引用回复这一行，heya 原来只拿 `replyToId` 认审批和提问，其余当新消息给主会话；Discord 又只给被引用消息的编号、不给原文，主会话看不到老板回的是哪一句。App 里在任务页发话是直接进任务的（`POST /api/tasks/:id/messages`）。
- 直送（`src/agent/router.ts` 的 `toTask`，在 `answer()` 里排在审批和引用作答的提问之后）：在老板私密的 Discord 出口，被引用的是 heya 对任务回报的回复（`Store.quotedMessage`：按 outbox 的 `platformId` 和出口找到那条，再看它的 out 事件的 `tasks`），只讲一个任务、这个任务还开着（`running`、`idle`），就把老板的话交给这个任务：和 App 走同一个 `sendAgentTask`（`[老板直接发来]` 标头、放开暂停、`originalText` 记用户原话），后面附 heya 那条回复的全文（Discord 上只显示了第一句；`src/agent/provenance.ts` 的 `quoteLines`，每行前加「> 」，标头字符改全角，超过 2000 字截断），在原出口回「✅ 已交给 #N 标题」。in 事件带 `handled: "task"`，App 照常显示老板的气泡。主会话不经手，任务做完的回报里照旧有「这一轮是老板直接发起的：…」。`sendAgentTask` 改用 `transaction()`，能并进 `acceptMessage` 的事务。
- 照旧给主会话：那一行讲了几个任务、任务已经关了或停了，或者引用的不是任务那一行（包括「✅ 已交给 #N」这句）。引用任务那一行的话一律不当别的待答提问的回答（原来引用任何消息、只要出口里正好一条待答提问就算作答，引用别的消息时照旧如此）。这些引用回复进主会话时，老板的话后面附「[老板引用] 老板在 Discord 上引用回复的是 heya（或：自己）之前发的这条：」和被引用那条的原文：heya 发的取 Discord 上那一段，发出后改过的（审批、提问处理后会改消息）取最后一次改成功的；老板自己的取 in 事件；超过 600 字截断。原文只进提示词，App 的气泡和排队栏仍是老板的原话；不是 heya 存过的消息就不附。人设两处说明了「[老板引用]」和直送。
- 密钥：App 的任务页对免费座位（`private: false`）带的任务会拒收带密钥的话，Discord 这条路不另查，因为 Discord 收到的话进 heya 前已经整条脱敏（`redactValue`，和 `scanText` 用同一套 `secretSpans`），密钥到不了任何会话。
- 不改的：App 里的引用（只用来补答提问）；命令、引用回复作答的审批和提问照旧先判。
