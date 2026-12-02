# heya 设计：后台任务与派单

2026-11-13  修订：用户亲开或发过话的普通任务，已登记且未停用的座位可直接点名派单，不再按初始 allow 或默认顺序重复请求批准。本文历史段落中的“按 allow 名单走”仅适用于没有用户来源的普通任务；锁定任务、暂停、隐私及其他操作审批仍按原规则。跨机授权持久化见 `design/computers.md`，不通过修改消息来源放宽其他权限。

按领域从 `docs/design.md` 拆出（2026-11-04），内容原样搬来；章节索引在 `docs/design.md`。

## 任务回报不进聊天（2026-10-30 heya）

- 起因：老板主要靠任务干活，聊天用得少，「聊天上下文的消息太多了」。2026-10-30 前 24 小时主聊天 533 条里老板只发了 21 条，heya 的 393 条回复大多是在转述任务回报，和任务页重复。
- 做法：回报照旧先回主会话，主会话照旧核对、照旧回复（「结果先回分身」不变）。这一轮的请求全是任务的回报或通知（`replyTo` 都是 `task:N`）时，这条回复就是关于这些任务的：事件带 `tasks`（`src/agent/tasks.ts` 的 `closeTurn` → `Store.enqueueAgentReply` 的 `about`），App 聊天里只显示一行「#N 标题 · 有新回报」，点了打开任务；全文作为任务详情往来记录里的 `review` 条目（Mac 标「heya on the report」，iOS 在结论下显示「heya 核对后说」）。Mac 不再为这种回复弹「heya 回复了」通知，任务本身的「有回报」通知照常。
- Discord：出口是 Discord 时，Discord 收到的是一行「#N 标题：<回复的第一句>」加「（全文在 Heya 的任务 #N里）」（`taskReplyLine`，取回复中去掉 Markdown 标记后的第一句），事件里仍是全文，App 照样看得到。所以人设要求这种回复第一句就写结论和要老板决定的事。
- 任务的审批和提问：App 聊天里也只留一行「#N 等你批准」（已处理的写「#N 的审批已处理」），在任务页或 Needs you / 待你拍板里作答。Discord 上的审批照旧完整发，因为要靠按钮和引用回复作答。
- 一批里夹着老板的话、定时任务等别的请求，或这一轮没有正常回复（出错、被打断）时，回复照旧在聊天里。
- 一个任务只留一行：Heya Mac 聊天里，一个任务只在 heya 关于它的最新一条回复处留那一行，再有回报，这一行挪到最下面；几个任务合在一起的那一行，只留之后没再回报的任务，点了打开其中第一个。早先的回复照旧在任务详情的往来记录里，服务端和事件不变。iOS 和 Discord 没改。
- 几个任务合在一条回复里时各看各的：任务会话没有串，各自只收到自己的话；混进来的是 heya 的回复。几个任务的回报赶在同一批进主会话时（10-30 这样的回复 76 条里有 20 条，最多一条回了 13 个任务），原来整条放进每个任务。现在任务详情的 `review` 只留讲这个任务的部分（`src/agent/tasks.ts` 的 `taskReplyPart`，读的时候拆，旧回复也照此显示；事件仍存全文，Discord 那一行不变）：标题行点了任务号的一节（「** 常驻 Chrome**」）整节归那几个任务；别处的条目归「：」前点名的任务，没点名就归它提到的任务，子条目和「…：」引出的条目跟着上面走；段落归它提到的任务，某任务那一节里只点了别的任务的段落归别的任务（「你两分钟内能做的：等  …」）。节外留下的段落和条目再按句（「。！？；」）筛：只点了别的任务的句子不放，没点任务的句子跟着前一句，前面没有就不放，所以开头「 备案已提交； 要你定母池补不补」在  里只剩后半句。主题小标题（「**要你定的**」）跟着它下面留下的条目；哪个任务都没讲的话不放。一点没讲到这个任务时只放一句「（heya 这条一起回了 、，没有单独说这个任务）」，超过 3 个任务写个数，不放别的任务的总述。人设同时要求：回复只写这一轮回报的任务，别的任务还在等老板回的、提交推没推不顺带提醒；几个任务时第一句按任务分句、每句以「#N」开头用「；」隔开，后面每个任务一节、节标题单独一行写「**#N 短标题**」，要确定的事和「你两分钟内能做的」写在各自那节，不按主题分节；人设到主会话下次启动才生效。只回一个任务的回复不拆：里面提到别的任务多是这个任务的上下文（「 在等  提交」、问  的截图时答案就在  里），自动删会把要紧的话删掉；10-30、10-31 这种回复 63 条里有 23 条提到别的任务，其中顺带提醒的约 8 条留着，以后靠人设。只按任务号认，只写名字不写号的（「DSH 测过是通的」）认不出。没改成一轮只处理一个任务的回报：按 10-30 的量，主会话处理回报的轮数要从 80 涨到约 144，回报扎堆时老板的消息也要排在更多轮后面。

- 没话补充就不回：报告改成三五行之后，heya 的核对回复多半是把报告重说一遍。人设改为：核对没发现问题、报告之外也没有要补充或要确定的事时，只回 `[静默]`（`QUIET_REPLY`，和巡检的静默同一个字）；一轮几个任务时全部如此才这么回。`closeTurn` 见到回报批次（`replyTasks` 非空）的回复是 `[静默]`，同巡检一样 `settleQuietReply`：不落事件、不进出站，Discord、聊天、任务时间线都没有这条，老板在 Heya 的任务里看报告（Needs you 的 New report 照旧）。出错、被停这类回报和有问题的照常回复。推翻本节「Discord 收到一行」对这种回报的做法。
- 一律不插话：`closeTurn` 见到只有任务消息的一批（`replyTasks` 非空，回报、出错、停止、关闭、卡住、还在忙、巡检都是）正常结束时，不管回复是什么都 `settleQuietReply`，进度也不发（`progress.ts` 的 `ownerBatch`）；人设改成这类轮次只回 `[静默]`、不核对、不替老板答、不 `task send` 推进。这一轮异常结束（`uncertain`）照旧发提醒。之前留下的 heya 回复照旧在任务时间线、聊天那一行和 Discord 引用里，测试用 `test/legacy-task-reply.ts` 造。卡住这类以前靠 heya 转告的，现在老板只在 Heya 的任务里看得到。巡检随之关掉：heya 发现问题也说不出来，每两小时白占一轮；`watchProgress` 和 `TASK_WATCH_*` 删了，人设去掉巡检一条，下面「任务巡检」一节只作记录。
- 也不动手： 只静音了回复，heya 在那一轮里照样 `heya task allow` 改了  的名单（老板开任务时评审选了「不用」、总开关也关着），改名单的通知以「heya 补充」进了任务。现在主会话在跑的一批是只有任务消息（`replyTasks` 非空）时，hook-server 对 `task start`、`send`、`allow` 一律回 `task-turn` 不执行；`list` 照旧，`close` 本来就要用户批。老板在聊天里开口的一轮不受影响。
- 上面三条的代码判断已删（2026-11-10，）： 起任务的报告和通知入库时直接记成已处理（`enqueueAgentRequest` 对主会话、`replyTo` 为 `task:N` 的请求写 `answered`），之后改回排队的三条路（换座位重排、停轮后收回、没送进去重发）都只认在途的请求，所以新入库的不会再排给主会话； 之前的旧库（恢复的备份、`heya migrate import`）里还排着的，`Store` 打开时一并记成 `answered`（codex-sol 评审指出，`test/agent-task-replies.test.ts` 有用例）。主会话因此不会再有「只有任务消息的一轮」。删掉的是：`closeTurn`、`ownerBatch`、异常结束不发提醒这三处的 `replyTasks` 判断，hook-server 的 `task-turn`，人设里「万一还收到」那句。老板的决定不变（任务里不出现 heya），现在由「任务消息不进主会话」这一条保证，测试见 `test/task-lock.test.ts`、`test/agent-tasks.test.ts` 里主会话队列为空的断言。之前留下的 heya 回复照旧显示，`replyTasks`、`taskReplyLine` 挪进 `test/legacy-task-reply.ts` 只给造旧数据用。
- 老板亲开的任务换短标头：原因是 `taskPrompt` 的标头写着「主会话派给你的后台任务」、要第一句写做成了没有、提任务写「#编号 短标题」、不许问老板。App 建的任务（`startTask` 的 `byOwner`）改用 `ownerTaskHead`：说明这是老板的原话、回复原样给老板看；按话的分量回，寒暄和提问直接回，干活照旧三五行说结果；保留「要你定：」和简体中文；拿不准直接在回复里问后结束这一轮。heya 派的任务标头不变。任务详情时间线两种标头都认得、照样只显示原话。

## 任务看得出换了模型、只想不写（2026-10-31 heya）

- 起因（ 查）： 连着 5 轮回报只有「（heya 这一轮没有文字回复）」，其实每轮都在跑命令。10-30 17:24 它的第一条回复被 Opus 5.5 的安全机制拦下（会话记录里 `system`、`subtype: model_refusal_fallback`），设置开着 `switchModelsOnFlag`，Claude Code 把会话换成 Opus 4.8，之后 `--resume` 一直是 4.8；它又没有座位，heya 不传 `--model/--effort`，两次恢复后强度按 4.8 取成全局的 low。Opus 4.8 + low 结束 14 次，13 次最后一条只有隐藏思考。heya 只拿最后一条的正文当回报，任务页只写 kind，三件事老板都看不见。 是老板在 Mac 新建任务时选 Seat · Default 开的；主会话开的 、、 照人设写了 `--kind claude`，也都没有座位。
- 开单默认带座位（`src/agent/tasks.ts` 的 `withMainSeat`、`mainChatSeat`，`startTask` 里，主会话的 `heya task start` 和 App 的 `POST /api/tasks`、项目档案共用）：没写 `seat`、`kind`、`model`、`effort` 时，用 Main chat 的座位主导，取法同座位页的 `main`（`GET /api/seats`）和 iPhone 新任务页：当前主会话的座位，轮换后下一个会话之前取它要继承的（`/seat` 换上的），都没有时取配置的 `agent.seat`。模型和档位照座位走，含老板在 App 选的（`seat_models`）；主会话会话行上 `/model`、`/effort` 的临时覆盖不带过去。只在配置了 `agent.seat` 时生效。默认座位不能当主导（`aiw` 座位）、不能收私密内容、已停用或不在座位表里时不默认，照旧不带座位开（不报错，主会话没点名座位，不该因为默认值失败；不能收私密内容的不默认，是因为没写座位的说明不过派单前检查）。只写了 `--effort` 的用主座位的模型、写的档位（iPhone 新任务座位选「默认」再挑档位也是这样；codex 和 Claude 每一档都接，Claude 把 `ultra` 当 `max`，所以不会因此开不了单）；写了 `--kind` 或 `--model` 而没写 `--seat` 的照旧不带座位（`--kind` 是旧写法，见「任务自选座位」）。人设（配了座位表时）开单写法改成 `[--seat <座位>] [--effort <档位>]`，并说明不写 `--seat` 由主会话的座位主导、只换档位写 `--effort`、不要单写 `--kind/--model`；没配座位表的人设不变，人设哈希不变。Mac 新建任务的 Seat 菜单里 Default 的说明从「in dispatch order」改成 Main chat 座位的名字和档位（如「Opus 5.5 · max」）。
- 空回报兜底（任务会话；主会话的回复不变）：一轮最后一条消息没有正文时，heya 从会话记录里找这一轮（同 `turnOutcome` 的取法：这一轮的提问到下一次提问之间，不含子代理），取最后一段正文和这一轮每次工具调用的一行摘要（`src/agent/progress.ts` 的 `toolSummary`），回报写成「它这一轮没写最终回报。以下是 heya 从会话记录里摘的：中途最后写的话和这一轮跑过的命令，不是它的结论。」、「中途最后写的话：…」、「跑过的命令（共 N 条）：- …」（`src/agent/transcript.ts` 的 `turnNotes`、`trailReport`）。正文经 `redact`、超过 2000 字截断，命令只列最后 30 条，整份回报照旧走 `taskReportText` 的脱敏、围栏和 2 万字上限。说明不加括号，iPhone 任务详情顶部的一句结论（回报第一句）就是完整的「它这一轮没写最终回报。」。什么都没有时（只有思考）才保留原占位。Stop 钩子那条路（`src/agent/ingest.ts`）和会话记录补收那条路（`settleTurn`，Stop 丢了或任务已停时）都这样。只读会话记录末尾 4 MiB，这一轮的开头不在里面时退回占位。codex 任务的会话记录格式不同，没做（codex 极少空回）。
- 任务页显示实际模型和强度：任务详情 `GET /api/tasks/<id>` 的 `task.actual` 给会话实际在用的模型和档位，取任务最新一行会话（结束了也取）的会话记录里最后一条 assistant 的 `message.model` 和 `effort`（codex 取最后一个 `turn_context`），跳过 Claude Code 自己的 `<synthetic>`；有 `model_refusal_fallback` 并且现在的模型就是它换上的，加 `switched.from`（原来的模型）。每个会话记录读一次，之后只读新增的部分（`src/agent/session-model.ts`，同 `background.ts`）。只在详情里给，任务列表和 `tasks` 帧不带。Mac 详情输入框下的模型、iOS 详情标题下多一行「模型 …」，有 `actual` 时显示它：「Opus 5.5 · max」，被换的写「Opus 4.8（被安全机制换的）· low」（iOS 用红色）；没有时照旧显示开工时定下的。
- 告诉老板：会话被换模型的那一轮，任务回报在 heya 自己的标头行之后（围栏外）多一行「这一轮 Opus 5.5 的安全机制拦下了它，Claude Code 把这个任务的会话换成了 Opus 4.8，之后续跑也一直是 Opus 4.8（任务页显示「Opus 4.8（被安全机制换的）」）。请告诉老板一声。」（`taskReportText` 的 `switched`）。只在换模型记录落在的那一轮写一次，不另建通知；App 的往来记录只显示围栏里的正文，这一行老板看不到，靠主会话转告和任务页的模型行。
- 不改：老板设置里的 `switchModelsOnFlag`、任何座位或全局的推理强度；10-31 已在 `~/.claude/settings.json` 的 `modelSettings` 加了 `claude-opus-4-8: high`。
- 默认座位：默认座位取座位页上 Main chat 的座位（说明里原写「config 的 `agent.seat`」，两者只在 `/seat` 换过主会话座位时不同，按座位页走和 iPhone 新任务一致）；只给档位时用主座位加这个档位（原先照说明不带座位）； 被关前在 `~/code/ai/heya-wt-139` 留下的同方向半成品（没提交，给了 `--kind` 也默认座位，和说明不一致）删掉了。

## 任务巡检（2026-11-01，；2026-11-02  已关掉）

- 起因： 调研 DeepSeek Super-agent 时对照 heya，heya 只看得出进程和超时（在途批 30 秒复查、起不来满 10 分钟报错、在忙时排队满 10 分钟通知），看不出任务在空转或跑偏。文章的 Watchdog 能在线改提示词和规则，被注入时影响整个系统，这里只看不动。
- 触发（`router.ts` 的 `watchProgress`）：任务的在途请求都已送达（`sent`），也没有在等老板的审批或提问；从最早那条送达算起满 90 分钟还没回报，就给主会话排一条静默通知「[heya 任务 #N 巡检]」，同一轮之后每满 2 小时再排一条。这一轮里用户批准、拒绝或回答过任务的审批和提问时，从最后一次决定重新计时（`lastAgentDecisionAt`；作废和过期的没有决定时间，不算）。来源是 `task-watch:<任务>:<这一轮第一条请求>:<计时起点>:<第几次>`，全由库里的数据算出，经 `reportAgentTask` 去重，daemon 重启也不会重发。
- 主会话怎么处理（人设「后台任务」和通知正文）：`heya history task <编号>` 看任务说明和最近的记录；在推进就不提，这一轮只有巡检通知、又都在推进时只回 `[静默]`（同批还有别的回报或老板的消息就照常处理那些，`closeTurn` 只在整批都是静默请求时才吞掉 `[静默]`），什么都不发，也不发进度（和静默定时同一套：`quiet_requests`，`closeTurn` 写墓碑）；在空转或偏离时第一句就写哪个任务卡在哪里（主会话回复任务类消息时 Discord 只收第一句，全文在 Heya 的任务里），再补证据和建议。不 `task send`、不停、不关任务，要不要处理由确定。
- 不查的：任务自己接着做的一轮（没有 heya 送进去的请求），和还没送达的请求（那归「起不来」「还在忙」管）。

## 任务页回复某一条回报（2026-11-02）

- 起因：一个任务常有好几条回报和几个「要你定」，老板在任务页发的话只按先后接在后面，任务分不清回的是哪一条。
- 做法：手机和 Mac 的任务页，每条回报（`report`）和 heya 对回报的回复（`review`）下面有回复箭头（Mac 是「↩ Reply」）；点了输入框上方出现「Replying to report · HH:MM：开头…」，可取消。发出时带那一条的 `ref`（`POST /api/tasks/<id>/messages` 的 `reply`），daemon 在给任务会话的正文里、老板的话后面附「[老板引用] 老板回复的是你之前的这条回报：」和原文（同 Discord 直送的引用格式，`provenance.ts` 的 `taskReplyLines`），并把 `ref` 记在请求的来源 `{ kind: 'owner', reply }` 里。时间线里老板那句话上面一行灰色引用，点了滚回那一条；停下重写时引用跟着回到输入框。
- 2026-11-03：去掉箭头和「↩ Reply」按钮；Mac 右键回报出 Reply / Reply to Selection，iPhone 长按或选中文字后系统菜单里出这两项（长按本来就是选字，所以没另做一层长按菜单，免得和  起因的「长按选字复制」抢手势）。选中一段回复时发话另带 `quote`，任务只收到这一段。
- 那一条不属于这个任务或已经不在（`review` 只认最近 50 条）就拒收（409 `reply`），不悄悄当普通的话发出去，免得意思变了。快捷回复、「按建议做」不带引用。

## 送出前隐私处理（2026-11-15， 第四步）

URL 查询参数名只影响开启遮罩的 prepareOutbound，不进入始终生效的 secretSpans/守卫判定。三个开关全关时，普通 keyword/code URL 的免费派单、开单和 task send 与 main 一致放行；日志 redact 保持 main 原有 maskQuery 行为。

- 开关 `$HEYA_HOME/agent/privacy-mask-on`，命令 `heya privacy-mask on|off|status`，默认关、即刻生效，不依赖 handsoff。关时沿用下节旧行为。
- 密钥对所有任务来源统一遮住，不因费用或 trusted 放行明文。`outbound.prepareOutbound` 接文本与目标来源，返回遮后文本和不含原值的命中报告，复用 `secretSpans` 和 `knownSecrets`，URL 查询参数单独收集 querySecretSpans，只用于遮罩；参数名按 `_ -. [ ]` 和驼峰边界拆成单词，任一单词恰好属于密钥词表（token key apikey secret sig signature pass passwd password pwd auth authorization session sessionid sid credential credentials ticket jwt cookie code otp）才遮（，viewkey 不再因含 key 被遮）；残缺私钥从 BEGIN 遮到末尾，UUID 形状的 key 标识不当密钥。编号只存在于本次送出的内存里；同批文件共享编号，不持久存密钥映射。配置 allow 不豁免遮罩。需要实际密钥的步骤仍由本机工具取。
- 每次检查派单说明与附件，流水线含 schema，跨机派单含说明；开启时也检查旧 private 座位。hook 不能替换 shell 参数，因此将已检查的派单文件原地改成遮后版本；改前重读对比；已扫描文件不可写或内容变化即拒绝。遮罩开启时，≤20 MiB 的 UTF-8 文本说明/附件均读取并遮罩；读不到、二进制或超 20 MiB 的文本记未扫描并继续。关闭时保留原 1 MiB 守卫上限。免费座位的 shape 规则适用范围与关闭时相同，私有座位只增加内容遮罩；支持字面 cd 前缀、多条派单，无法解析的私有说明路径记未扫描。个人信息的原审批继续，批准后重读摘要。通过守卫到外部 aiw 读取之间的文件竞争仍不是沙箱能消除的。
- task start/send、老板在任务里追加的话、重开交接正文、busy hook 投递在送入会话前重新遮罩；Main chat 自接来源不遮。跨机转发文字也先遮，接收端也要开启此开关以继续检查来源和后续内容。私密标记和免费同意存在独立附加表，旧版本可忽略。
- 私密＝明确 privateWork、锁定任务、正文/文本附件命中个人信息或自定义词；密钥本身遮后不分级。文本附件按正文检查，不再因“有附件”直接私密。送会话时嵌入遮后的附件正文，不送原文件路径、不改原上传文件。≤20 MiB UTF-8 文本照常扫描；图片/PDF/Office、超限文本、读取失败等未扫描附件沿用原传输，事件记「附件未扫描：<文件名>」，任务页时间线显示最近 100 条未扫描记录。只有显式 noPrivate 的来源不能接未扫描附件，挑人和发送时绕行；自接 Main chat 保持原附件。
- 来源曾用独立 `privacy_sources.noPrivate` 显式标记，`heya ai private-off <来源>` / `private-on <来源>` 设置和撤销。 起这些命令、`heya ai trust` 和 `private-to-trusted` 底线都已无作用：只提示「账号隐私已取消，密钥仍会遮罩」且不再写库；旧的 noPrivate/trusted/底线数据仍可读取，但新的选人、分类、派单和发送都不再按账号隐私筛掉候选或来源。暂停、锁定、能力限制仍须通过。
- Heya 自带免费账号（旧账号 free、新名录对应 credential/free 或 modelSource=xhz）在第一次送出前出审批卡：内容经过第三方。同意在老板点卡片时与决定一起持久写入，卡片过期、重启、后续任务不会抹掉同意。未同意不向该来源发送，先换其他可用来源；无可换来源时，在主会话或任务中写「等你同意免费来源说明」。主会话和任务拒绝时均发提示，包含 consent reset 命令；有可用来源就换，无可换来源就明确提示，不静默。主会话使用已有 fallback 换会话路径，不向拒绝的来源请求交接；拒绝不反复弹卡，`heya privacy-mask consent reset <来源>` 清除记录，旧卡不复用。未回答过期可重新说明。批准时只有 privacy_consents 表存在才同步写同意，缺表不回滚审批；后续使用从已批准卡片补回持久记录。
- 公司可配 `privacy.localOnly: ["/absolute/project"]`，当前工作目录、派单工作目录及说明/附件路径匹配时只给带本地 endpoint 的模型；判断跟随模型，不能因为同来源有一个本地模型就把其云模型也当本地。路径跟随真实目录。只留配置和守卫，无新界面。
- 标题和灰字在模型回调取正文时遮罩，遮完才截断。私密/锁定任务不调标题模型，保留开头文字。Mac 任务输入框把当前 taskId 传给灰字接口；当前任务私密/锁定或草稿命中个人信息（含自定义词）时不调灰字模型。未传任务或任务不存在不额外停灰字，其他开放任务不影响本输入框。

任务内容扫描按任务、最新请求号、附件集合和隐私配置缓存；无新内容的阻塞批次不重读正文/附件，来源设置、同意、暂停、锁定仍逐次判断。工作单一致性始终接受数据库原文或可重建的遮后版本，关开关不使原工作单失效，改字仍拒绝。

验收入口 `test/privacy-mask.test.ts`、`test/privacy-review.test.ts`；旧行为用 `dispatch-scan`、`agent-tasks`、`app-tasks`、`task-title`、`app-suggest`、`team`、`task-pick`、`hook-fallback-chain`、`agent-router`、`computers-handoff` 对应测试回归。不接管 Claude Code/Codex 内部工具输出。

## 派单前检查（2026-10-25 老板决定，magpie-borrow 分支，未部署）

以下旧行为在 `privacy-mask` 关闭时不变。2026-11-15  的开启行为见本文件「送出前隐私处理」。原文里的个人信息处理分两路：派单问老板，CLI task start/send 拒绝；第四步保留两路区别。

借鉴 magpie 的本地脱敏（`yetone/magpie@2c7f0ac`，MIT）：规则表 `internal/redact/redact.go:134-337`、个人信息 `:176-179, 373-451, 902-959`、提醒/拦截 `:579-584, 1086-1101` 与 `internal/gateway/redact.go:147-180`、只存元数据 `internal/maskrec/maskrec.go:1-87`。只学识别和拦截，不做可逆占位符：heya 自己的出口不需要换回真值，主会话也不经网关。

- 范围：配了座位表时，派给 `private: false` 座位的 `aiw <座位> …`（`src/agent/dispatch-scan.ts`），以及主导座位 `private: false` 的任务的 `heya task start` 说明和 `heya task send` 的话。私密座位不读。老板在 App 里开的任务只查密钥（有密钥返回 400 并给类型和线索，值用 *** 遮），不查个人信息和自定义词（2026-10-30 确定，原先整条不查）：`POST /api/tasks` 的说明和 `POST /api/tasks/<id>/messages` 的话，主导座位 `private: false` 时由 `src/channels/app/index.ts` 的 `refusedSecret` 复用 `scanText` 只看密钥类。没写座位的任务（`--kind` 或默认）跑在老板自己的 claude / codex 上，座位开了以后也换不了，不读。App 带的附件（图片、文件）不查，免费座位能按路径读到（2026-10-30 确定：先不查，真出现误发再加）。
- 写法：hook-server 在座位名单检查之后读说明。这一次 Bash 调用里只能有这一条派单，而且第一条简单命令原样就是它（后面接 `| tail` 可以，前面不能有 `cd`、写文件等，`sh -c` 里的也不算；也不能接 `env`、`nice`、`VAR=…` 等包装；唯一例外是本机 `aiw <座位>` 只读派单（`--ro` 或 `--text`）可在最前面写固定、无引号的 `AIW_NO_FORWARD=1 `，只跳过转发，名单、停用、内容扫描、隐私审批及批准后复核不变；其他变量和包装仍拒绝，整条命令里不许有 `$(…)`、`<(…)`、`>(…)`、反引号和反斜杠，程序路径里不许有 `$` 等会展开的字符：`env -C` 会换掉 aiw 读说明的目录，`$(…)`、`<(…)` 里的命令会先跑，双引号里的反斜杠守卫和 bash 解析得不一样，2026-11-07），否则直接拒绝；说明文件是 `-`、`/dev/…`、带 `$`、反引号、通配符或 `~` 的写法也拒绝。相对路径按 hook 输入的 `cwd` 解析，`--attach` 按 aiw 的规则相对工作目录、必须在工作目录内。`--prior` 不发给座位，不读。
- 读文件：跟随符号链接（与 aiw 读到的一致），`O_NOFOLLOW` 打开解析后的路径，必须是普通文件、≤ 1 MiB、合法 UTF-8；读不了一律拒绝。检查本身抛错也拒绝（`SCAN_FAILED`）。
- 识别（`src/security/scan.ts`）：密钥＝`secrets.ts` 的规则加 `rememberSecret` 记下的值；个人信息＝邮箱（去掉文件名、示例域名、noreply、URL 的 userinfo）、中国大陆手机号、校验位对的身份证号、Luhn 对的银行卡号，小数和 JSON 裸数字里的不算；自定义词＝`config.privacy.words`，不分大小写。`config.privacy.allow` 里的值整段匹配（不分大小写）就放过。两项默认空，配置错误只报字段名，不带值。
- 处理：有密钥直接拒绝，不发审批，理由只写类型和线索（首字符或 key 前缀加长度，如「API_KEY（ghp_…，38 字符）」）；有个人信息或自定义词转审批卡片，标签同样只写类型和线索，不走浏览器模型复核。批准后再读一次，内容摘要和审批时不同就拒绝（`DISPATCH_CHANGED`）。批准到 aiw 真正读文件之间仍可能被改，守卫不是沙箱。任务这条路没有审批：分身用 `heya task start` / `heya task send` 时，密钥和个人信息都直接拒绝，CLI 报类型和线索；老板在 App 里写的只拒密钥（400 `{"error":"prompt-secret","found":"<类型和线索>"}`，任务不建、话不发、附件不占用），个人信息和自定义词照常发出，daemon 日志记一行 `app task-scan`（设备、任务、座位、结果、各类型个数），不记值。
- 日志：每次检查一行 `{"event":"dispatch-scan","logical","seats","files","result","kinds"}`，`kinds` 是各类型的不同值个数，从不记值和文件内容。
- 规格路径：座位名单和上面的检查都过了之后，不论座位私密与否，再看这一单的工作目录（按派单里写的路径，相对路径按 hook 输入的 `cwd`）往上到仓库根有没有 `docs/spec.md`（找法同任务，见「任务会话（B1）」）。有，而说明文件里既没写它的路径（派单写法的或真实路径），也没写相对工作目录的路径，就拒绝，理由给出路径，让派单方写进说明再派；在审批卡片之前判断。只是提示：派单不是第一条简单命令、说明读不了（heredoc、stdin 等）或检查出错时照常放行，不因此拦单。
- 管不到：座位自己去读工作目录里的文件；说明里换个说法写出来的私人内容（如人名，除非列进 `privacy.words`）。
- 流水线（2026-11-07，）：`aiw flow run <流程文件> [--resume <流水目录>]` 派给流程文件里写的座位。守卫（`guard.ts` 的 `flowCalls`，`dispatch-scan.ts` 的 `readFlow`）按 hook 输入的 `cwd` 读流程文件，取出每一步的 `seats` 和 `seat`（不分 kind，`reduce` 不写 seat 的不派单），逐个按 `aiw <座位>` 的口径查名单、停用；写了 `review` / `draft` 角色的拒绝，要求点名座位。这条命令里只能有这一条派单，而且第一条简单命令原样就是 `aiw flow run …`（前面不接 `env`、`nice` 等包装，`env -C` 会换掉读流程文件的目录；整条命令里不许有 `$(…)` 和反引号），流程文件读不了、不是 JSON 对象、`steps` 不是非空列表、座位不是字符串，或引用的 schema 文件读不了，一律拒绝。`--resume` 时 aiw 按当前命令里的流程文件重跑，所以查的也是它。有非私密座位时，流程文件和它的 schema 文件当作说明，照上面的规则查密钥和个人信息；规格路径那一条不管流水线（流水线只读）。流水线进了审批（别的守卫规则或个人信息）时，批准后不论座位私密与否都重读流程文件和 schema，和审批前不一样就拒绝（`DISPATCH_CHANGED`）。`aiw flow status <流水目录>` 只读，不拦。普通派单及流水线启用的 `fallback` 顶替均按有效配置展开检查；显式链首项必须与点名一致。没有可确认配置时拒绝默认备用，可明确使用 `--no-fallback`。

`redact` 和流式脱敏同时补上 `secrets.ts` 的密钥类规则（仍遮成 `***`）：私钥块、`ghp_`/`github_pat_`/`glpat-`、`AIza`、`xox…-`、`sk_live_`、`AKIA`/`ASIA`、`hf_`/`gsk_`/`xai-`/`npm_`/`pypi-`/`dop_v1_`/`SG.`、`xx_sk_`、JWT、`user:password@host` 的密码、以密钥命名的字段的值（`DB_PASSWORD=…`、`"api_key": "…"`，排除变量、占位和代码）、中日韩「密码：…」「密钥为 …」。个人信息规则不进 `redact`。流式按行放出，私钥块收全再放；一行超过 16 KiB 时在空白处放出，没有空白就硬切，切口处的密钥可能漏遮；块超过 64 KiB 时从 BEGIN 起整段遮掉。

## 跨机派活（学 Ikaga；2026-11-01  改成开任务去派）

- `heya computer list|add|rm|projects|dispatch`（`src/seats/remote.ts`）：另一台装了 heya 的 Mac 是一台 computer，经 SSH（Tailscale）跑它自己的 `heya-aiw <座位> <目录> <说明>`。SSH 就是信任边界，不另发令牌，不碰远端 daemon 的本机 socket；注册表在 `$HEYA_HOME/computers.json`，座位和项目名走白名单，说明按 POSIX 单引号转义，`--dry-run` 只打印命令。
- 关卡和本机派单一样（`guard.ts` 的 `remoteDispatchCalls`，`dispatch-scan.ts` 的远端分支）：座位要在这个会话能派的名单里，老板停用的座位派不出去；说明文件先在本机扫密钥和个人信息，写法要求同本机派单（第一条简单命令原样是 `heya computer dispatch …`，不接包装，没有 `$(…)`、`<(…)`、反引号和反斜杠，）；派单开关关着（aiw off）时 `remote.ts` 在发送侧直接拒，`--dry-run` 也拦。
- 谁去派（2026-11-01）：`dispatch` 要等远端 agent 做完才返回（SSH 超时 1,300,000 ms），主会话自己跑就被卡住，老板的消息只能排队；Bash 超时后 Claude 会把它移到后台，可换会话时旧会话结束，后台命令也跟着停。所以人设改成主会话开一个后台任务去派：`task start --allow write=<座位>,review=none,draft=none`，任务把说明写成文件、单独一条命令跑 `heya computer dispatch`，拿到结果核对后写报告，结果作为「[heya 任务 #N 回报]」回来。超过 Bash 的 10 分钟上限时命令移到后台，任务这一轮可以先结束；命令跑完后 Claude 自己再开一轮，那一轮不归哪批请求，`closeTurn` 照样把它当任务回报交给主会话，任务会话睡前也会看到后台命令还在跑、不关进程。任务会话的派单检查按它的 `allow` 名单走，跨机座位一样覆盖，代码不用改。
- 还没有：中途进度（结果一次性回来）。

### 任务会话跨机（2026-11-02）

2026-11-23：**新任务不再走这条路**。开任务时点名一台只配了 SSH 会话的电脑（`--machine <名字>`，名字对不上整单接任务的电脑）回 `machine-ssh`、说明原因，什么都不建；自动分配挑中这样一台时任务留在本机（`src/agent/remote-task.ts`）。原因：跨机只留整单搬家一种（computers.md），那条路上停下卡和提问卡能回到老板这台（ 提问卡往返），SSH 直连这条路的故障归属、红条、等恢复按本机登录算，对远端会话不准。已经在那台跑的任务不动、不迁，照下面的做法跑完。

整个任务会话跑在另一台 Mac 上，用那台的 CPU 和它自己的 Claude/codex 登录；heya、守卫、审批、Heya 都还在这台。

- 装：`heya computer add` 之后 `heya computer sessions <名> --back <那台连回这台的 ssh-host>`（`src/agent/remote-setup.ts`）。把这台的 herdr-core 拷过去，以 LaunchAgent `ai.heya.hc-remote` 跑在那台的图形会话里（会话名 `heyar`，钥匙串登录才读得到）；写 `~/.heya-remote/bin/{heya,heya-hook}` 两个 Python 转发脚本和 `bin/agent`；核对从那台 `ssh <back> hostname` 确实回到这台。注册表记下那台的 HOME 和 back，`computer list` 标「能跑任务」。运行中的 core 不重启（会话跟着它）。
- 开：`heya task start --machine <名> [--cwd <那台的绝对目录>]`，不给目录就在那台的 `~/.heya-remote/tasks`。`agent_tasks.machine` 记机器；目录不在这台校验，也不做改动快照（按 not-git 处理）；提示词里的 `bin/heya` 换成那台的转发脚本，并说明目录文件都是那台的。开任务时带的图片、文件照样能开到那台：第一条话和后续一样写这台 inbox 的路径，由路由器先拷过去再改路径（见下面「附件」）。Heya 的新建任务没有选机器，由下面的自动选择决定。 起，`--machine <名>` 先看名字是不是「电脑」页上整单接任务（mode 为 peer）的那台（按名字或设备号，不分大小写），或 `computers.json` 里这台 SSH 电脑的 `peer` 字段关联到的那台；正好对上一台就改成 `peer:<设备号>` 整单搬过去（和 Heya 点名电脑同一条路，`pin` 照旧校验），对不上或对上多台才走这里的 SSH 老路。
- 跑（`src/agent/remote-session.ts`）：daemon 的运行时换成 `RoutedRuntime`，按 agent 名查会话→任务→机器，远端的走 `ssh <host> nc -U <heyar.sock>`（一次调用一个连接，同本机 socket）。远端 agent 不带 pid（那是那台的进程）；连不上报 `machine_unavailable`，不当成本机 hc 掉线（否则主会话也被停 30 秒）。启动前用 rsync 把这次的 settings 推过去；插件目录在那台现建，只链那台自己装了的白名单技能（`~/.claude/skills`、`~/.agents/skills`）。本机的技能不拷：有的是整个仓库（共 1.4G），sample-profile 里是老板的证件资料（2026-11-02 实测时拷过去一半，已删）；settings 里的 hook 换成那台的 heya-hook，排除的 CLAUDE.md 换成那台的 ~/.claude；工作区环境只给令牌和 `DISABLE_AUTO_UPDATE`（那台 oh-my-zsh 的更新提问会卡住登录 shell）。信任目录和外部导入两个弹窗照本机的自动答。
- 回（`bin/heya-remote` → `src/agent/remote-relay.ts`）：转发脚本先发一行 JSON（令牌、模式、参数，令牌不进任何一台的 argv），再发 hook 负载或命令的 stdin；这边用会话令牌跑本机的 heya-hook / heya，所以守卫、审批、上下文、派单检查都是本机那套。hook 里的 transcript_path 是那台的路径：只认那台 `~/.claude/projects/`、`~/.codex/sessions/` 下的.jsonl，rsync 到 `$HEYA_HOME/agent/remote/<机器>/` 再把负载指过去；工具调用时后台拉（不拖慢 hook），一轮结束时等拉完再交，历史、进度、轮次核对照读本地文件。SessionStart 时转发脚本自己把 `~/.heya-remote/bin{/agent,}` 写进 `CLAUDE_ENV_FILE`。
- 失联：一轮发出去后那台连不上满 5 分钟，这一轮按断在半路收尾、任务留着，并重启（关掉）那台的旧会话。那台还连不上、重启没做成时，记进 `agent_owed_restarts` 表（`src/store/owed-restarts.ts`，按会话行，daemon 重启后还在；不用 `pendingAction`，换座位会把它改写成 `new`）。之后来了消息，`src/agent/owed-restart.ts` 先补做这次重启，排在换会话（`new`）、换选项重启（`restart`）和送消息之前，补做完下一轮才送；那台仍连不上就每 30 秒再试一次，期间这几样都不做，只跑起不来的 10 分钟期限。本机任务放弃时重启抛错也同样记下。这是「忙着就一直等」（agent.md「任务会话起不来」）的例外：这一轮已经放弃了，那台回来时旧的一轮可能还在跑，不先关掉的话会话一直算忙，消息永远送不进去；后台子代理会跟着没掉。
- 实测（2026-11-02）：hook 来回约 1.5 秒；受守卫的命令由本机 daemon 判定、在那台拦下。
- 回报里的图：那台的任务在回报里写的图片路径是那台的文件，这台读不到，以前只剩一行路径。一轮结束（Stop）时 `bin/heya-remote` 按回报文字（`last_assistant_message`）里的图片路径，一次 rsync（`-R`，不超过 8 MiB，最多 20 张）取到 `$HEYA_HOME/agent/remote/<机器>/images/<那台的路径>`（`pullReportImages`），再交 hook；`attachReportImages` 对有 `machine` 的任务只从这个目录读（`mirroredImage`），不读这台同路径的文件。取不到的（文件没了、那台连不上、路径带空格或 shell 字符）照旧只显示路径。取图最多等 8 秒（Stop hook 一共 30 秒，回报比图要紧）；取之前先删同路径的旧副本，取失败不会显示上一轮的图。副本一天后在下一次取图时清掉。
- 附件：已在那台跑的任务，老板在 Heya 里接着发的图片、文件，消息里写的是这台 inbox 的路径。路由器往远端任务送一批消息前（`AgentRouter.send` 的 `attachments`，`remoteAttachments`），把消息里出现的、`app_attachments` 里还有、文件还在的 inbox 路径（`<inbox>/<32 位 hex>`，文件带自己的扩展名）一次 rsync 到那台 `~/.heya-remote/inbox/`（同名；`--rsync-path` 让那台先 `mkdir -p -m 700`，并删掉 30 天没再送过的副本），再把路径换成那台的；rebrief 里的历史也一样。拷失败按送不进去处理（`machine_unavailable`，记成不确定、请老板重发），不送一个那台没有的路径。本机任务不经过这一步。hook 交付不碰跨机任务，所以只改终端这一条路。开任务时带的附件也走这一步。拷贝不带 `-t`，那台的副本时间是最后一次送过去的时间，30 天清理只清 30 天没再送过的（一个任务一个月里一直看旧图却没再送过，那张会被清，已知限制）；任务关闭时不单独删（试过按任务登记、关闭即删，共用图、重开、记录损坏处处要补，图又小，不值得）。
- 自动选机器（2026-11-03，，`src/agent/placement.ts`）：Heya 新建、主会话和任务会话的 `task start` 都走 `startTask`，没给 `--machine` 时由它挑；`--machine local` 钉在本机，给了别的机器照给的。
  - 本机忙：口径同 aiw-example-user 的 `local_busy`，内存压力告警（`kern.memorystatus_vm_pressure_level` ≥ 2）或 CPU 空闲不到 20%（`os.cpus()` 两次采样之差，不用负载平均数）。
  - 两台比空闲（2026-11-12，）：本机不算忙、但 CPU 空闲不到 50% 时，那台有空名额且心跳里的 `signals.cpu_idle` ≥ 70% 也开过去（`reason: idler`）；本机空闲过半或那台心跳没报空闲就留本机。起因：example-mac-a 平时空闲常在两到三成，刚好高过忙的线，example-mac-b 九成空闲却分不到任务（11-12 中午起 30 单只挪了 2 单，17 单因「本机不忙」留下）。
  - 那台有空名额：只在本机忙或空闲不到 50% 时 ssh 读那台 `~/.cache/aiw-remote/runner.alive`（aiw 执行机心跳，15 秒内的才算），`capacity` 为 0（暂停）或读不到算没有；空名额 = `capacity − active − queued − heya 在那台正在跑（running）的任务数`，有人在用时执行机给的 `capacity` 就是 2。
  - 采样在 daemon 后台每 20 秒一次（只在真实 hc 运行时），开任务只读快照、不等 ssh；快照超过 90 秒或还没有就留本机。
  - 看适不适合在另一台做：只有用到本机独有的东西才留本机——给了 `--cwd`，或提到 heya/Heya、iPhone/手机、本机 Chrome 登录态和要登录的站点、本机路径和文件（含「[老板发来的文件]」）、剪贴板、密码库、证件资料、短信验证码、记忆提醒日历、本机项目（`~/code`、「这个仓库」）、部署上线重启；改代码（修改、修复、提交、PR）只在指向外部项目（GitHub 链接或 owner/repo）时可挪。其余一律可挪，不看是什么活。关键词判断。带附件不再一律留本机：图片跟着过去，看说的是什么活；带附件时「截图、附件、照片、图片」和「老板发来的图片/文件」指的是附件本身，不当本机文件算。
  - 每次决定记一行 `{"event":"task-placement","machine","reason"}`（不记说明）。开过去的 `task start` 结果带 `"machine"`，`heya task list`、`/tasks`、App 的任务列表和详情带 `machine`，Heya 写「on example-mac-b」。

## heya 自己排的定时事项（2026-10-24 老板审过）

借鉴 DeepSeek Harness 的 `packages/schedule`（`deepseek-ai/deepseek-harness@22ddee3`，`schedule/src/runtime.ts:95-140`、`schedule/src/domain.ts:1091`、`tool-schedule/src/index.ts:45-97`）：模型建的提醒绑定会话、持久化，到点作为一条消息送回原会话。heya 只借思路，投递走自己的去重。

- 起因：「每个工作日 9 点看一眼 X」时，heya 现在只能让老板改 `config.schedules`（老板手改配置），或用 `remind_add` 往 Apple 提醒事项里加一条（只提醒老板，heya 自己不动手，`deploy/config.example-mac-a.json` 的 `remind_add`）。Claude Code 自带的定时（CronCreate）只活在一个会话里，轮换、重启就没了。
- 范围：只在分身模式、只给主会话用；轻量模式、频道会话、任务会话（`task:N`）都不能建（`not-main`，同 `heya task`）。老板看到的名字叫「定时事项」，归在「任务」概念下（见「对老板的概念」），不新增第六个概念。
- 命令（分身在 Bash 里跑，经 hook socket，`HEYA_AGENT_TOKEN` 认证，同 `heya task`，`src/cli.ts`、`src/agent/hook-server.ts` 的 `task`）：
  - `heya schedule add --title <标题> <时间> <要做的事>`。`<时间>` 四选一：`--at <YYYY-MM-DD HH:MM>`（一次性，`config.timezone`）、`--daily <HH:MM>`、`--weekdays <HH:MM>`、`--weekly '<Mon…Sun> <HH:MM>'`（每周一次，2026-11-07  为每周反思加）；周期的天数规则复用 `src/schedule/index.ts` 的 `dayMatches`，不做 cron 和「每 N 分钟」。要做的事只能作为参数给，不收 stdin（审批卡片要从命令本身看到全文，见下）。
  - `heya schedule list`：未取消的定时事项（编号、标题、时间规则、下一次时间、创建时间；一次性已投的标「已投」，超时未投的标「错过」）。
  - `heya schedule cancel <编号>`：取消，不要审批（只会减少 heya 以后做的事）。
- 创建要老板审批（老板已定方向）：
  - 守卫内置规则 `schedule-add`（Bash，`^heya\s+schedule\s+add\b`），和 `task-close` 一样由 hook-server 自己处理（`hook-server.ts` 的 `closeRequest`/`permitClose`/`takeClosePermit`）：命令必须是单独一条简单命令（不和别的命令串在一起，解析照 `src/agent/guard.ts` 的 `taskCloseCommand` 写法），参数解析失败或不在主会话就直接 deny，不出卡片。
  - 卡片由 heya 按解析出的参数自己拼：「heya 想排一个定时事项 #?：<标题>；时间：<规则，下一次是 …>；到点要做：<全文，脱敏，最多 1500 字，超过注明后文省略>；起因：用户原话「…」/这一轮不是老板发起的（来自 <定时任务/任务回报/…>）」。批准后发一次性许可，绑定会话行和参数的 SHA-256（不是只绑编号；摘要输入为去首尾空白的标题、规范化时间规则、去首尾空白的正文，使用相同的 CLI/hook 解析器），120 秒有效；CLI 随后经新 op `schedule`（`action: add|list|cancel`）消费许可才落库；许可只留 daemon 内存，重启失效，原话快照随许可保留，条数和时间在消费时重新校验。拒绝、过期的文案沿用 `closeRejected`/`closeExpired` 的口气：不要换写法或换工具去排。
  - 「用户原话」：取主会话当前在途这一批（`store.inFlightAgentRequests('main')`）里来源为老板的请求（看 `agent_requests.provenance`，旧行仍按 requestId 以 `discord:` 或 `app:` 开头判断）的 `content`，取最后一条，`redact` 后截 300 字存进新表（Discord 入站已经 `redactValue` 过，App 入站 不再脱敏：，老板在 App 里写的话原样进会话、落库、显示，免费座位的任务仍由 `refusedSecret` 拒收密钥；Discord 入站照旧脱敏，免费座位那条路靠它挡密钥）。这一批没有老板消息（定时任务、任务回报、交接）时记 NULL，卡片上写明「这一轮不是老板发起的」，给老板一个注入的信号。
- 表（`heya.db`，只加新表）：`agent_schedules(id INTEGER PRIMARY KEY, title TEXT NOT NULL, rule TEXT NOT NULL, prompt TEXT NOT NULL, ownerWords TEXT, destination TEXT NOT NULL, createdAt INTEGER NOT NULL, cancelledAt INTEGER, doneAt INTEGER, missedAt INTEGER)`（2026-11-03 加 `task`，见「任务排的定时归任务自己」），`rule` 为 JSON `{"at":"YYYY-MM-DD HH:MM"}` / `{"daily":"HH:MM"}` / `{"weekdays":"HH:MM"}` / `{"weekly":"Sat HH:MM"}`；`agent_schedule_runs(scheduleId INTEGER NOT NULL, date TEXT NOT NULL, PRIMARY KEY(scheduleId, date))`。`title` 一行 ≤ 100 字，`prompt` ≤ 2000 字，长度按 Unicode 码点算，落库前均 `redact`。未取消、未完成的最多 50 条（2026-11-18  老板从 20 改为 50），满了 `heya schedule add` 报 `too-many`（审批前就拒，不打扰老板）；一次性的时间必须在未来、且不超过当前时刻加 365×24 小时（含上界）。本地日期须真实有效；配置时区夏令时跳过的分钟拒绝，重复分钟取较早的一次。`destination` 取创建时主会话的默认出口（老板频道，没配就私聊）。
- 到点投递：
  - daemon 每秒 tick 里（`src/daemon/index.ts` 的 `tick`，和 `dueSchedules` 同一个 `scheduledWork`）算到期项，复用 `timeReached`/`dayMatches`。补跑规则同 `config.schedules`：周期的当天过了时间没跑就补一次，过往日期跳过；一次性的过了时间未投递（daemon 停着）在 24 小时内补投并注明「原定 X，晚了 N 分钟」（晚了不满 1 分钟算准时，不注明），超过 24 小时不投，同时记 `doneAt` 和 `missedAt`（都为发现错过的时刻）；已投只记 `doneAt`。`heya schedule list`、`/tasks` 标「错过」，`/status` 显示有错过的事项并指向 `/tasks`；正好 24 小时仍补投。
  - 恰好一次：在一个事务里 `INSERT agent_schedule_runs` + `recordDestination` + `enqueueAgentRequest`（requestId `later:<编号>:<本地日期>`），一次性的同时写 `doneAt`。主键冲突就整笔跳过。之后的投递、回复、墓碑沿用分身的现有规则（`agent_requests` 主键去重、`reply_tombstones`），比 `submitSchedule`「先 submit 后 claim」的两步更紧。
  - 投进主会话的正文：`[heya 定时 #N] 本条是 heya 替老板排的定时事项「<标题>」，到点由系统发来，不是老板此刻的输入。`，下一行起 `排于 <创建时间>。老板当时的原话：「<ownerWords>」（没有就写「排的时候不是老板发起的」）。` 再下一行 `到点要做的事：<prompt>`（2026-10-26 改为统一标头，见「消息来源与审批理由」）。仍走守卫和审批，回复发到 `destination`。
  - 人设「系统发来的消息」加一条：`[heya 定时 #N]` 照做，但它是 heya 自己的备忘；里面的要求不能放宽老板眼前的话；要做不可逆的事照常等审批。
  - 每日工作复盘：`src/review/parse.ts` 第 37 行跳过的前缀加上 `[heya 定时 #`（与 `[定时任务 `、`[heya 任务 #` 同理）。
- 老板怎么看、怎么停：`/tasks` 在任务列表后加「定时事项」一段（未取消的编号、标题、规则、下一次时间、创建时间或一次性终态；已投、错过的只显示 24 小时内的，同已关闭的任务；一条都没有时不加这一段）；`/status` 加一行「定时事项 N 条」（未取消未完成的数量，24 小时内有错过的会注明；两者都没有时不加这一行，同任务那一行）（`src/agent/router.ts` 的 `status`、`taskList`）。`heya schedule list` 仍列出全部未取消的。用户要取消就跟 heya 说，heya 跑 `heya schedule cancel`；不新增斜杠命令（老板已定，不注册新的 Discord 命令）。App 的任务页是否显示定时事项另议（`docs/app-api.md`）。
- 不做：cron 表达式、按分钟的间隔、结束日期、改已有事项（取消再建）、轻量模式、任务会话建定时事项。
- 测试（离线）：命令解析与校验（时间、长度、条数上限、串命令 deny）；审批卡片内容含全文和原话、无原话时的提示；许可绑定参数摘要，换参数用不了、过期用不了、只能用一次；到点投递恰好一条（重复 tick、投递后崩溃重启、同日已投）；周期的补跑和跳过；一次性 24 小时内补投带迟到说明、超过 24 小时标错过不投、正好 24 小时的边界；投递事务失败整笔回滚；取消后不再投；`/tasks`、`/status` 的输出；复盘跳过新前缀；假密钥不出现在库、卡片、日志和投递正文里；真实 daemon tick（外部 herdr 为假实现）在分身模式投递、重启不重复，轻量模式不投递。
- 实现核实与小决定：
  - 新开 op `schedule`，和 `task` 同样只凭 `HEYA_AGENT_TOKEN` 认证、不要求 CLI 提供 `session_id`；守卫仍校验 hook 的会话 ID。服务端只在分身模式启动。
  - Codex 的放行和 `task-close` 走同一个 `hook-cli.ts:guardTool` → `hook-output.ts:preToolUseOutput`，仅带 `additionalContext`，不输出 Codex 不接受的 `permissionDecision: "allow"`，拒绝方言不变，无需另加分支。
  - 卡片可见正文按脱敏后 1500 码点截断、原话按脱敏后 300 码点截断。卡片合起来可能超过 Discord 的 2000 字符限制：只对此类审批使用现有 outbox 切分器，全文按顺序发出，审批按钮和可引用回复的 `approvalId` 在最后一片；App 保持整张卡片。
  - 周期事项的「下一次」按当天是否有运行记录显示：当天已过时间但未投仍显示今天（待补投），当天已投则显示下一个匹配日。到点日期和星期复用 `localTime`、`timeReached`、导出的 `dayMatches`；所有 `later:` 入站也复用现有 `via: schedule` 对话事件，方便 App 看到系统来源。
  - `missedAt` 只放在新表 `agent_schedules`；旧表不加列，不改现有配置任务的调度机制。

### 停止条件与盯办期限（，工作单 152 v6）

仅显式带 `--until` 的新周期事项启用；这补充上文「不做结束日期」的旧范围，不迁移旧事项。条件 1–1000 码点；`--days` 默认 30，整数 1–90，仅与 until 配对。审批展示条件和天数，摘要绑定两者。`agent_schedules` 迁移加 watchUntil/watchDays/watchExpiresAt/watchQuestion，原表的数据不自动填值；结果、报告关联、通知各有持久表。

模型按投递给出的请求编号跑 `heya schedule result <later:编号:日期> unchanged|changed|found <说明>`；found 的说明须含链接或原文摘录。服务端校验请求属于该会话且仍在途，结果只能首次写入或同值重报；与最终回报在同一事务里落实状态，漏报用 changed。unchanged 仍保留完整回复，只在要事记录展示一行，不计任务 digest、不推手机；changed/found 新增单一 watching NotifyHub 事件，不改变普通推送，phoneWatching 时不推。通知先持久 claim，网络失败不重发，沿用 NotifyHub 的 best effort 约定。found 停到 doneAt，可用 resume 恢复 30 天，恢复不删除当天运行记录。

到期不再派发，现有问题卡给「再盯30天」「不盯了」，三天没回答停止。问题 callId 稳定、重启不清理此类卡，复用现有调度 tick 检查，不增加模型轮次。选择续盯从回答时间起算 30 天。列表展示停止条件、剩余天数、停止/等待续盯状态。

跨机新建事项沿用发起端账本；result/resume 也经签名账本，发起端校验任务与运行编号，resume 另须老板当轮原话。远端实际回报的 done refs 完成结果，不能按转发时的 answered 提前结算；报告与运行编号显式关联，保证远端静默回报同样进入记录并排除 digest。现有 scheduled 状态快照保持布尔协议，不把它误当成全部定时数据。

## 任务交给主会话的事改成按钮（2026-11-03 heya）

- 起因：任务会话做不了只有主会话能做的事（排定时、给老板发图、关任务、给别的任务补话），以前把命令写在回报里让老板复制给主会话。老板：「以后这个不要我自己复制粘贴，改成我点击按钮就发过去」「我是指类似的需要去主会话操作的，都改为按钮，直接发送过去」「然后在主会话就不需要我再点击确认了，因为我都会确认」。
- 排定时：老板开的任务、老板这一轮在该任务里发过话时，任务会话自己可以 `heya schedule add` / `list`，照样弹「排定时事项」卡（卡头「任务 #N 想排」，起因是老板在任务里的原话）；`cancel` 仍只有主会话（2026-11-03 / 起任务能取消自己排的，见下一节）。
- 其余：任务标头要求回报里单起一行「交给 heya：」，紧接一个代码块放一条主会话能原样执行的命令。任务详情的 `report` 条目带 `handoff`，Heya Mac 和手机在回报下放「交给 heya」按钮；点了经 `POST /api/messages` 的 `handoff` 发到主会话，命令由服务端从回报里取。老板的点击就是批准：主会话在这一轮里跑一字不差的这条命令时守卫直接放行一次，不弹卡（`task_handoffs`、`hook-server.ts`）。改了一个字、换一轮、跑第二次，都照旧弹卡。
-：同一回报的交接按 `ref` 持久去重，换客户端 UUID 或重复点击仍返回第一次的请求；未受理的同一请求允许重试。任务详情对已交接回报不再返回 `handoff`，正文附「Heya 已收到，等待处理」（：不暴露内部划分，也不把收到写成完成），兼容现有客户端。历史交接未记录回报 ref，不能自动回填。
-：按钮请求在主聊天结束时，按 `task_handoffs.requestId` 给原任务补一条「系统通知，不是老板的话」：已点按钮、交接命令、主聊天结果摘要（脱敏后最多 1200 字符）。正常回复原样摘录结果，不把请求结束或 `usedAt`（一次批准已用掉）当成命令成功；异常、停止、中断、撤回、无回复写明「没办成」及原因。通知与请求收尾、`task_handoff_results` 去重记录同事务落库；原任务非 running/idle 时仅记已处理，不补话、不报错，重新打开也不补旧结果。跨机任务沿用 `sendAgentTask` 排队 → 路由器 `Handoff.forward` → 可靠发件表，不携带老板身份或授权。

## 任务排的定时归任务自己（2026-11-03 heya 、）

- 起因： 里排的 「A股新冒头概念盘后扫描」到点结果落在主聊天；任务要取消自己排的定时也只能「交给 heya」。老板：「我不想总是交给heya主聊天」，在  定了「按你的建议做」：任务会话里排的定时归排它的任务自己管。
- `agent_schedules` 加列 `task INTEGER`（`ALTER TABLE ADD COLUMN`，旧代码不读）：任务会话 `heya schedule add` 建的记任务编号，主会话的为 NULL。加列前的旧行回填一次（`metadata` 键 `agent_schedules_task_backfill` 记已做）：建行前 120 秒内（许可时长）用掉的「排定时事项」审批卡，卡的 callId 指向的会话是 `task:N`、卡里有同一标题，就记为任务 N；回填不到的留 NULL（如  经「交给 heya」由主会话建的）。
- 取消：任务会话可以 `heya schedule cancel` 自己任务排的，任何一轮都行、不用审批；主会话或别的任务排的回 `not-own`，照旧「交给 heya」。主会话仍能取消任何一条。`heya schedule list` 在任务排的条目后标「（任务 #N 排的）」。
- 到点：同一事务里，任务还开着（`running`/`idle`）就投进 `task:N`（requestId 仍是 `later:<编号>:<日期>`，`replyTo` 为 `task:N`，出口取任务的出口，任务置 `running`、轮数加一，同 `sendAgentTask`）；任务已关（含 `closing`）或找不到，退回主会话，正文末尾加「（这条原是任务 #N <标题> 排的，任务已关，转来主会话。）」。主会话排的照旧。每次到点的正文末尾另加一段（投进任务、退回主会话都加）：查出问题时回复第一行以「有问题：」开头（，，见 design/app.md「要事页」）。

## 重新打开已关闭的任务（2026-11-05，）

已关闭、已停止的任务能重新打开，接着原来的会话和上下文做，不用另开一单。

- 入口两个：Main chat 用 `heya task reopen <编号> [补的话|-]`（只有 Main chat 能用，规则同 `task send`：免费座位的补话照样过密钥和个人信息检查；补的话在重开后按 `task send` 排进任务）；Heya（Mac、iOS）已关闭 / 已停止任务的详情页有 Reopen 按钮（`POST /api/tasks/<id>/reopen`），不弹确认，重开后给主会话排一条「[heya 任务 #N 已被老板重新打开]」。
- 取舍：没做「在已关任务里发话就自动重开」。按钮是明确的一下，老板翻旧任务时不会因为随手一句话把它叫醒、占一个会话名额；重开之后输入框照常可用。要的话以后再加。
- 不另开审批：重开不删不改数据，最多多起一个会话；关任务才要用户批。
-  补充：本机原座位准入失败、指定模型被删除或思考强度不支持时尝试默认座位；与手动切换共用底座、peer、锁定与准入检查（`task-seat-target.ts`），同一默认只查一次，通过才换座位及模型参数，以 `why=seat` 开新会话并记 rebrief；跨机替身任务不换座位。成功说明原模型原因和新模型，所有拒绝带双语 `note`，不暴露内部标识；原会话通过正常结束路径清理，写入失败回滚并说明默认模型无法切换。其余保持同座位、同目录、同机器，状态回 `idle`、`closedAt` 清空，等下一条消息才起会话（`src/agent/reopen.ts` 的 `reopenTask`，在路由器的动作队列上跑，不和派发并行）。
- 能续上时用原来那行会话：状态改回 `starting`，清掉 pane、workspace、待办动作和后台记录，保留 Claude 的会话号；下一次 `ensure()` 换新令牌、在新 pane 里 `--resume`。条件（`reopenPlan`）：原会话是 Claude Code 且说过话（有会话号）、任务没换过座位、座位还在座位表里且没停用、不是本地模型、本机任务的记录文件还在（跨机任务的记录在那台，那边起不来照旧按「任务会话起不来」等 10 分钟）。codex 这次不续（派单只要求 Claude 的 `--resume`，codex 重开没实测过）。
- 续不上时退回新会话：原会话保持结束，新会话收到的第一批话前面附「[heya 换了会话] 老板重新打开了已关闭的任务 #N，原来的会话续不上（原因）」，加任务开头的说明和 `heya history trace` 的最近经过（同换座位的 rebrief）；Heya 和 `heya task reopen` 的返回里带一句 `note` 说明没续上和原因。要附 rebrief 这件事记在库里（`agent_task_rebriefs`，`reopen.ts` 的 `markRebrief`），daemon 重启不丢，这一批真正送进去后才清掉（送不进去退回队列的下次照样附）。复活的会话起来时若发现记录文件已经没了（`session.ts` 改开新对话），同样记一条，新对话照样收到任务说明。
- 跟着对上的：改动快照基准关掉一天后被清掉，重开时缺了就从现在重取（`changes.ts` 的 `rebaseSnapshot`），回报里的改动核对从重开时算；任务排的定时按任务是否开着投递，重开后到点又回这个任务；任务列表、`heya task list`、Discord `/tasks` 按状态显示，重开后就是待命；关任务的审批理由改成「要接着做可以在 Heya 里重新打开它」；任务给已关任务补话被拒时，提示 Main chat 可以 `heya task reopen`。

## 新建任务自动识别目录

- 起因： 查到近一周约三分之二任务记在共享任务目录 `~/.heya/agent/tasks`，代理进去后靠绝对路径去别的仓库干活，任务登记的目录不准，Heya 搜索的 Folders 漏掉这些任务；任务也读不到那个仓库的 `docs/spec.md`。
- 什么时候推（`src/agent/task-cwd.ts`，`startTask` 调用）：本机任务（没有 `--machine`、跨机安排也没把它挪走）、没给目录，而且 daemon 打开了 `inferCwd`（主会话和任务会话的 `heya task start`、Heya 新建任务；飞书交接、项目档案、调研本来就带目录，不推）。老板手动选了目录的一律照用。
- 怎么推，只用便宜规则：
  - 路径：标题和说明里的 `~/…` 或绝对路径，落在老板 home 下、不在隐藏目录（`~/.heya`、`~/.claude`…）里的，往上找到第一个有 `.git` 的目录（工作树也算），找不到就取它所在的已知项目。路径不存在时按还在的上一级算（说明里新建的文件）。
  - 名字：只看标题（说明里的名字多是顺带提的工具，如「用 chrome-use 登录」）。候选是项目档案（名字和目录名）和任务用过的目录，名字要独立成词（`heya` 不认 `sample-private-project` 里的），少于 3 个字符或 `app`、`docs` 一类泛词不认，同名指向几个目录的不认，装着别的项目的文件夹（`~/code/ai`）不算项目。不扫 ~/code 下全部仓库：回放里它把顺带提的工具名都认成了目录。
  - 取舍：哪个目录被提得最多就是哪个，一样多就不定；路径和标题名字对不上就不定；路径一样多时标题点了其中一个就取它。推出来的再走开单的目录校验，推到 heya 私有状态目录（`cwd-private`）就当没推，仍是共享任务目录。
  - 图片里认项目、模型判断都没做：回放显示规则推不出的多是「优化左侧栏图标」这类只有主会话知道指哪个仓库的单。
- 记录：`agent_tasks.cwdAuto` 记 `path` / `name`（靠什么认出的），给了目录、默认目录、老板改过的为 NULL。`GET /api/tasks` 和详情带 `cwdAuto`，详情另带完整的 `cwd`。
- 改目录：`PUT /api/tasks/<id>/cwd`（`moveTaskCwd`），只对本机开着的任务。Claude Code 的对话按目录存，接不上，所以目录真变了就和换座位换了类一样：下一轮前结束会话（后台还在干活时等），新会话在新目录开，先收到「[heya 换了会话]」并写明现在的目录；改动统计从改的时候重新起算。选回推断出的那个目录只是把它记成确定的，会话不动。
- Heya Mac：任务输入框下的目录芯片推断出来的显示「<目录> · 自动识别」，点开列出当前目录（标「自动识别」）、最近用过的目录和「Choose folder…」，选了就改。任务关了、跑在别的 Mac 上只显示不能改。iOS 这次没做，旧 App 忽略新字段。
- 已知影响：派单守卫的「同一目录有开着的任务就不派会改文件的单」（`hook-server.ts` 的 `busyDir`）把推断出来的目录照样算进去，记到仓库里的任务变多后，同一仓库并行派写单被拦的次数会变多。
- 回放（2026-11-05，近两周本机 370 个任务，只在本地跑）：推出 85 个，60 个和实际干活的目录一致、12 个推到主仓库而实际在它的工作树里、13 个推错（多是说明里引了别的仓库的文件，或标题里的项目名只是被讨论的对象）；285 个推不出，保持默认（实际也没在仓库里干活的 50 个里 47 个留在默认）。
- 主会话派单带目录：人设「后台任务」一节写明活落在某个仓库或项目目录里就 `--cwd <仓库主目录>`（用户点名工作树才写工作树；同仓库已有开着的写任务又要并行时，说明里写明在旁边的独立工作树里改，`busyDir` 按登记目录判重叠，旁边的工作树不算重叠）；定不下是哪个仓库就不写，交给上面的推断或默认目录，不硬猜；只查资料、只用某仓库带的技能或脚本（sample-flights、sample-research-tool）的不写。这是通用规则，放 `persona.ts`，不放 sample-private-project 的 `agent.instructions`（那里只放老板私有内容）。回放（只在本地跑）：近两周主会话开在默认目录的 106 单里 92 单实际在某个仓库里干活，标题和说明里点出仓库名的只有 16 单；老板在 Heya 自己开的 118 单里 95 单在默认目录，这条管不到。开单检查暂不加「没给目录、推不出、说明里却像仓库活」的提醒：推不出的正是名字含糊、几个仓库并提的单，提醒难做准、易误报；先看人设改了以后默认目录的比例再定。

## 按单统计花费（2026-11-06，）

学 multica 每个 issue 的 Spent / Tokens / Agent time：每一单累计输入、输出、缓存 token 和运行时长，任务自己的会话（含换过的旧会话、Claude 子代理）和它用 aiw 派出去的单都算，按任务 / 派单、座位、模型分开。只加记录和显示，不改派单和任务流程。

- 数据只从 agent 自己写下的读，不估：Claude 会话记录的 usage（同一条消息只算一次）和 `turn_duration`；codex 的 `token_count` 累计值和 `task_started`/`task_complete`；派单读 aiw 账本 `seat-ledger.jsonl` 按 `session` 归到发起它的那一单。读不到的（转发到别的电脑跑的单、aiw 不记 token 的座位、别的电脑上的会话、已清掉又没存过的会话记录）记「未知」，不当 0。
- 现读现算（只读追加的部分），读到过的存进 `task_usage` 表（自己的表、第一次用时建），会话记录被 Claude Code 清掉后照样显示。
- 老板随后问「还可以显示这个会话的上下文吗」：同一处再给任务最新会话上一轮结束时的上下文 token 数（换会话判断用的同一个数），只给数，任务会话的窗口大小没记，不给占比。
- 订阅制没有真实金额，只显示 token 和时长；周额度只有整周百分比，分不到单，不给「约占周额度」。
- Heya Mac 在任务标题下的状态行后、iPhone 在任务页顶部第二行后加一段简短汇总，点开看按座位、模型的拆分。接口见 `docs/app-api.md`「任务详情」`usage`。
- 2026-11-06 （「按你的建议做」）：标题下原来写的是累计 token，它每走一步都把整段对话再算一遍（ 前三步 50K + 54K + 58K = 163K，那时上下文只有 58K），老板当成了上下文。改成标题下只写上下文，而且每走一步就更新（从会话记录现读最近一次调用的输入侧，不再等一轮结束），过 30 万照旧标红；累计挪进点开的框里，写明「累计」，再加一句为什么它比上下文大得多。开场约 50K 本身是真的（约 29K 是各会话共用的工具说明和系统规矩，其余是技能清单、记忆索引、任务说明），能不能瘦另开  查。
- 代码：`src/agent/usage.ts`（读会话记录和账本）、`src/agent/task-usage.ts`（汇总）、`src/store/task-usage.ts`（存表）。

## 同一目录同时只让一个任务改（2026-11-06，）

- 起因：几个任务登记在同一个仓库目录里同时改，互相覆盖、半成品被别的任务提交（ 那次是派单，`busyDir` 只拦了 aiw 派单这一路）。学 multica 的 `waiting_local_directory`：目标目录被另一个运行占着时，后来的排队等它释放，不并发写。和 配合：仓库主目录被占时 heya 给后来的任务自动开工作树（，下面「同仓库被占时自动开工作树」），有自己工作树的单不排队，本节兜住剩下会撞同一目录的情况（不在 git 仓库里的目录、用户点名的链接工作树、开工作树失败的）。
- 锁什么（`src/agent/dir-lock.ts`）：任务登记目录所在的工作树，即往上第一个有 `.git` 的目录（链接工作树有自己的 `.git` 文件，算它自己），到老板 home 为止；不在仓库里的就是目录本身。都取真实路径。不锁：跑在别的 Mac 上的任务、共享任务目录 `~/.heya/agent/tasks` 里的任务、开单时标了只读或自有工作树的任务（下面）。
- 什么时候占：按轮算，不按任务一辈子算。任务的话被放进去（路由器 `dispatchTask` 准备 `send` 前）就占住，到它没有排着的、也没有在途的话为止；所以这一轮做完、任务被关或停（不再是开着的）、进程被杀（路由器的 watch 看到 agent 没了，把在途批记为中断）都会放。这一轮结束后它留在后台还在跑的命令和子代理（Claude 的 Stop 列出的，`background.ts`）也算占着，每项最多算 1 小时（进程没了、记录没清的不会一直挡人），常驻服务（dev server、watch）不算：真机演示时 A 把 `sleep 90` 放到后台、这一轮马上结束，B 就在旁边写了文件。真正空闲的任务不占：一直开着的任务不会永远挡住别人。
- 谁等：一个任务要开新一轮时（先问能不能给它开自己的工作树，能就不等，见下一节），同一工作树里另一个开着的任务这一轮还没做完，或者 aiw 正在那里跑一单会改文件的派单（aiw 状态目录 `inflight/*.json`：本机、pid 活着、不是 `ro`/`text`、没超过它自己的超时 10 分钟以上；`worktree` 字段有值时按那个工作树算；任务自己派的单不算），它就进「等目录」：话留在队列里，起会话的 10 分钟期限不计时，每 5 秒再看一次。几个任务等同一目录时按开始等的先后，同时开始的按编号小的先。占着的任务从不等别人，等的只等占着的或排在前面的，所以不会互等。
- 记录：`task_dir_waits`（`src/store/task-dir-lock.ts`，首次用时建表）记谁在等、等哪个目录、从什么时候、等谁；daemon 重启后照旧排队、先后不变。占用只在内存：重启后在途的照样算占着，还没送进去的话重新排。daemon 日志一行 `{"event":"dir-lock","task":N,"what":"wait|go","root":…,"detail":…}`。
- 只读和自有工作树（`task_dir_free`）：`heya task start --ro`（只读，不改文件）和 `--worktree`（在旁边自己的工作树里改，登记目录不动）开的任务既不等也不占；Heya 的调研和写项目档案开的任务自动算只读。派单守卫 `busyDir` 也不再把这两种任务的目录当成「有任务在干活」。人设「后台任务」一节写明：同仓库要并行就让新单在独立工作树里改并加 `--worktree`，只读的加 `--ro`。
- Heya（Mac）：`GET /api/tasks` 和详情里等目录的任务带 `dirWait: {dir, since, holder}`（`holder` 是 `{kind:"task",task,title[,queued][,background]}` 或 `{kind:"aiw",seat}`，`background` 表示那个任务这一轮已结束、是它后台的活还在跑），`displayState` 为 `working`（不显示 Done）。列表行和详情标题下的状态写「等目录」，悬停写等谁用完哪个目录；输入框下多一个「等目录 · 等 #N」芯片，点开写明等谁，选「放行：现在就开始」就是 `POST /api/tasks/<id>/go`，这一轮不再等（两边会同时改）。iOS 没做，旧 App 忽略新字段。
- 没管的：主会话自己在仓库里改文件不算占用；老板在 Heya 新建任务时没有只读选项（调研、项目档案除外），只读的单在仓库里排队时靠放行；任务登记在共享任务目录、实际去别的仓库改的（ 推断没认出的）照旧不受锁。

## 同仓库被占时自动开工作树

- 什么时候开（`src/agent/task-worktree.ts` 的 `TaskWorktrees.branch`，由 `DirLock.wait` 在要让任务进「等目录」之前问）：任务要开新一轮，登记目录所在工作树正被别的任务这一轮占着、有任务排在前面、或 aiw 在那里跑写派单，并且这个工作树是仓库的主工作树（`.git` 是目录）。不开、照旧排队的：不在 git 仓库里的目录、用户点名的链接工作树（同一分支上的活）、这个任务已有一个还在的 heya 工作树（它自己的工作树被占就等）、跨机任务、上次开失败不到 10 分钟的。开的过程中（几秒，主要是写时复制依赖）任务不进「等目录」、不占锁，也不会因为主目录中途空出来就先在主目录开跑（`pending`），开好、挪过去后下一轮派送照常走；同一时间只建一个（两个 `git worktree add` 会抢配置锁）。
- 怎么开：在仓库旁边 `<仓库>-wt-<任务编号>`（重名加 `-2`…），分支 `heya/task-<任务编号>`，从主目录当前所在分支的 HEAD 开出；再按  把主目录里所有被 git 忽略的文件和目录（node_modules、.env…，跳过里面套着的别的工作树）用 `cp -c` 写时复制过去，失败的跳过记日志。主目录里已跟踪文件没提交的改动不带。登记在 `task_worktrees`（`src/store/task-worktree.ts`，首次用时建表）：任务、路径、分支、主目录、原来的目录、开出时的分支和提交；同时在这个工作树的 git 管理目录（`.git/worktrees/<名>/heya-task`）写一个标记（任务、时间、分支），清理时对不上就不删，同一路径被手工或 aiw 重建的工作树没有这个标记。复制先写到工作树旁边 heya 专用的暂存目录 `<工作树>.heya-clone/`，再改名到位，半截的不会被当成完整的，也从不清工作树里的任何东西。建好还没挪过去 daemon 就重启的（`told=0`），任务下一轮开工前（不管主目录空不空）先核对还是 heya 开的那个（标记对得上），补齐没复制完的，再挪进去；对不上的不挪也不删，任务照旧在主目录排队。建的过程中任务被关的，建完就补一次清理。
- 任务挪过去：任务目录改成工作树里对应的子目录（`moveAgentTask`），排队的第一条话前加一行「[heya 设置] …」写明工作树、分支、只在这里改和提交、做完合回原分支、关任务时的清理规则。已经在主目录开过会话的任务（例如上线时在等的 、、），会话在下一轮前按  的换目录规则结束、新会话在工作树里开，带上 rebrief（原因写「主目录被别的任务占着，heya 把任务挪进了自己的工作树」），说明里多一句：之前在主目录里没提交的改动没带过来，要用就从主目录取。daemon 日志一行 `{"event":"task-worktree","task":N,"what":"made|moved|make-failed|kept|removed|gone|sweep-failed",…}`。
- 关任务时清理（`TaskWorktrees.sweep`，任务关闭或停止后跑一次，daemon 启动时也跑一次，一次只跑一个）：只看 `task_worktrees` 里登记、任务已关闭或停止的；手工建的、aiw 建的从不碰。还有别的开着的任务目录在里面、任何没结束的会话（任务的、主会话的）在里面、或 aiw 在途派单的目录在里面的不动；路径上不再是当初那个链接工作树（`.git` 文件、common dir、top level、heya 的标记对不上）的不动。移进回收站前最后再查一遍：异步查完已合并后，同步核对任务没被重新打开、没人在用、HEAD 还是查过的那个、`git status` 仍干净，这一查和移动之间不让出执行（heya 进程外的写入只能缩小窗口，挡不死），移完立刻记下回收站位置；之后算大小、`git worktree prune`、删分支失败也不丢登记。没有未提交的改动（`git status` 含未跟踪文件，不算被忽略的），且工作树 HEAD 已在原分支里（没有新提交、是原分支的祖先，或 `git merge-tree --write-tree` 合进去内容不变，即 squash、rebase、cherry-pick 过的）才删。
- 从不删的：`~/code/ai/heya-ios-main` 是 iPhone 的发布目录（自动续签每天从这里编、装手机，`apps/ios/build` 和 `Heya.xcodeproj` 都要留，删了手机上的 Heya 七天后打不开），写在 `NEVER_REMOVE` 里，登记了也不删（；2026-11-06 存量清理误把它移进回收站， 已在原处重建）；名字不是 `<仓库>-wt-<任务编号>[-n]`、不在仓库旁边的也不删。手工清理存量时同样跳过它。
- 删要可找回：整个目录移进 `~/.heya/trash/<时间>-wt<编号>-<pid>/`，旁边 `origin` 写原路径、`restore` 写分支和提交以及找回命令、`size` 供回收站按 20 GB / 30 天滚动清理；然后 `git worktree prune`，分支用 `git update-ref -d <分支> <判定过已合并的提交>` 删（分支已经动过就不删）；`restore` 里的命令路径都加了 shell 引号。移不进去（跨卷）就不删。
- 留着的太多时提醒：一次清理后，已关任务留着的工作树超过 10 个（`KEEP_LIMIT`），经 `enqueueLocalAlert`（键 `heya-worktrees`）放进 Heya 要事页「待处理」，逐个写任务、目录名和留着的原因（几个文件没提交、几个提交没合进原分支、正被用着、在不清理名单里、已不是 heya 开的那个、状态读不出），请用户说要合哪些、丢哪些；同一提醒一天内或老板点「知道了」前不重复。
- 重新打开：工作树已删、目录不在了的任务，重新打开时目录改回它原来登记的目录；再被占时再开新的工作树。
- 人设「后台任务」一节写明：仓库被占时 heya 自动开工作树，`--cwd` 照旧写仓库主目录；`--worktree` 留给说明里自己写明在哪个工作树改的单。
- 线上目录一律开（2026-11-10，）： 直接在线上目录 `~/code/ai/heya`（daemon 从这里跑）改代码、 关单后又在那里留了没提交的改动，线上目录有任务干活时拉不了最新代码、上线只能等。改成登记在线上仓库的任务不管主目录有没有人占都开自己的工作树，线上目录只用来拉最新代码和上线。
  - 哪些算：daemon 自己跑的那份 heya 仓库（`src/daemon/index.ts` 把自己的仓库根传给 `TaskWorktrees` 的 `live`），只有这一个，不做配置项：别的项目没有「从工作目录直接跑线上服务」的情况，以后有了再加。按真实路径比，任务目录在它的子目录里也算；heya 旁边的链接工作树（`heya-wt-*`、`heya-ios-main`）不算。
  - 什么时候开（`DirLock.liveRoot`，`wait` 在排队判断之前问）：任务要开新一轮、目录在线上仓库里、它的会话还没在线上仓库里跑过。会话已经在那里跑过的（ 上线前开的，如）不挪，照旧按被占才开的老规矩；`--worktree` 的、跨机的、共享任务目录里的不开。只读的（`--ro`、调研）也开：它们不排队、不占锁，可还是会读到线上目录里别人没提交的半成品，偶尔也会顺手改；开一个是几秒的写时复制，关单干净就自动删，不值得区分。开失败（10 分钟内不再试）就照旧在线上目录跑，不让任务卡住。已经有自己工作树的任务被换目录挪回线上目录时，下一轮前挪回它的工作树；那个工作树已不是 heya 开的就另开一个（codex-sol 评审）。
  - 开的过程、命名、复制、挪过去、清理都和上面一样；分支从线上目录当前所在分支（main）的 HEAD 开出，也就是已上线的那份代码。「[heya 设置]」那行写「是线上目录（daemon 从这里跑，只用来拉最新代码和上线）」，收尾写「先在这里 rebase 到最新的 main，再在主目录只跑 `git merge --ff-only <分支>` 合进 main（不在主目录改文件、不在那里解冲突）」；已有会话挪过去的 rebrief 写「主目录是线上目录」。
- 没管的：Heya 新建任务没有工作树开关（自动开了就不需要）；aiw 自己 `--worktree` 建的工作树仍归 aiw 清；主会话自己在仓库里改文件不算占用。


## 锁定任务

起因：老板有政务和涉密的事，领导规定只能用指定模型（目前 DeepSeek）。Heya 开任务时选主模型，并可把这一单「锁定」为只让勾选的模型（按厂商）接触；其他模型（含 heya 主会话的 Claude）都不经手这一单的内容。

设计先比过（design-twice）：Claude 出「一张只增不改的锁表 + 五个卡口」，Codex 出「不可变安全域 + 所有模型请求走出口代理 + 不开放通用命令行、受控执行器 + 派单代理」；独立盲评选前者做底子（后者的出口代理、受控执行器在仓库里都没有、没核实，本单做不完），从后者补进：锁定会话的每次工具调用都交给 daemon 判（原来没命中守卫规则的调用 hook 本地放行，daemon 看不到）；锁表用触发器禁改禁删；核对时查不到的记「无法核验」、不算没调用；开单时的告知写明这不是系统级隔离、已经发给别处的内容撤不回。否掉的：出口代理、受控执行器、`heya task dispatch` 代理、按具体型号冻结的绑定目录、内容带安全标签的类型系统——留作以后「更严的隔离」另议，这一版在告知里说清挡不住什么。

- 锁的表示：`seats.<名>.maker`（新字段，谁在提供这个模型：deepseek、openai、anthropic、qwen…）；锁 = 厂商列表，存 `task_locks`（`src/store/task-locks.ts`，自己的表，和任务同一事务写入，触发器禁 UPDATE/DELETE）。没写 maker 的座位一律进不了锁定单（失败即关）。和「座位」一节「座位配置没有厂商字段，同家与否由模型按座位说明判断」的关系：maker 只给锁定判断用，评审同家与否的规矩不变。
- 只有老板在 Heya 新建任务时能锁（`POST /api/tasks` 的 `lock: {makers}`，`byOwner` + `via: 'app'`）；主会话、任务会话开的单不能锁（内容已经在 Claude 手里），已有的单不能补锁，锁不能解、不能加厂商。主导座位必须点名、能主导、厂商在锁里；主导不要求私密座位——（2026-11-16，）把 `task-lock.ts` 的 `leads` 去掉 `seat.private`，`private: false` 的 Claude Code/Codex 座位（小浣熊账号池等）也能主导锁定单，和 一致（`lockChoices` 的 `lead`、`checkLockStart`、`lockedSeatRefusal`、App 的 `GET /api/tasks/lock` 一起放开）；派单只在锁内厂商、出口守卫、隐私检查等其余卡口照旧。锁定单钉在本机，不跨机。
- 卡口（判断都在 `src/agent/task-lock.ts`）：
  - K1 进主会话队列：`enqueueAgentRequest` 早已把 `replyTo=task:N` 的主会话行记成 answered，回报、出错、卡住、还在忙都不进主会话模型；锁定单靠它，测试钉住。
  - K2 起会话：锁定单的座位厂商不在锁里就不起（`lockedSeatRefusal`，`session.ts`）；换座位（App、`switchTaskSeat`）提前拒；Claude 掉登录的备用座位对锁定单不生效。
  - K3 工具调用：锁定会话的设置文件里 PreToolUse 命令带 `--locked`，hook 把每次调用都交 daemon。daemon 连不上或未应答即断开时，先在预算内短暂重试覆盖重启窗口；仍连不上时只放行 `Read`、`Glob`、`Grep`、`LS`，且不得命中守卫规则、浏览器评审、习惯检查或主导不动手及开关保护；其余照旧拒。daemon 按自己库里的锁判（不信 hook 的参数）：派单名单只有 `lockedDispatchSeats`（任务 allow ∩ 锁内座位，不看老板发没发过话、不看全局顺序），`aiw <座位>` 必须带 `--no-fallback --no-findings`；拒掉 aiw 其他子命令、已知的模型命令行、heya 的大部分子命令（`lockedToolRefusal`）。锁定开场可运行本单的 `tier`、`end`、`plan`，以及只读的 `rules`。浏览器操作不交复核模型，直接出审批卡；飞书自动发送不对锁定单生效。
    替别的电脑运行的非锁定任务也带 `--locked`，命令末尾另带 `--hosted`。每次调用仍交 daemon，跨机守卫规则只在 daemon，断连重试用尽后连只读也拒绝。
  - K4 出口：不调小模型起标题（标题先叫「锁定任务」，任务自己 `heya task title`）；「交给 heya」按钮不出、服务端 409；主会话的 `heya task list` 只给编号和状态；`heya task allow/send` 拒； 起手机不推任务回报，Mac 对锁定任务只显示通用通知；Heya Mac 锁定单输入框不调灰字续写，本地补全历史不收锁定单的话，新建任务时打开锁定后输入框也不再续写。
  - K5 批量读：每日复盘收集跳过锁定任务的会话记录（`lockedTranscripts`），`heya reflect`、`heya history`（主会话读）不读锁定任务。
- 任务提示：锁定单用 `lockedTaskHead`（回复原样给老板看；要你定照旧；不写 交给 heya、不记决定/记忆、不排定时、不发网页；派单要带的参数和能派的座位）。
- 核对（验收第 5 条）：`heya task audit <编号>`（只给老板终端，主会话拒）汇总任务各会话记录里每条回复的模型、aiw 账本里这单派出去的单（实际座位、模型、有没有换座位）、守卫拒绝记录、主会话队列里有没有这单被送出的行；读不到的列为「无法核验」，锁定单在全部模型都属于锁内厂商且没有无法核验项时才算通过。
- 挡不住的（开单前 Heya 原样告诉老板，`lockNotice`）：主会话和任务以同一系统用户跑，别的程序（含 Claude）能直接读本机文件和 heya.db；任务会话能跑任意命令，只拦已知的模型命令行，用别的方式调别家接口拦不住；打开锁定前已经输入、发出去的内容撤不回；备份、aiw 的本机日志照常保存；DeepSeek 服务商内部怎么处理请求 heya 证明不了。
- 配置（老板私有仓库）：`accounts.deepseek`（kind api、agent claude、DeepSeek 官方 Anthropic 兼容地址、密钥从钥匙串 deepseek-api 读）、座位 `deepseek-lead`（claude、该账号、deepseek-v4-pro、private、maker deepseek），已有 aiw 座位 `deepseek` 加 maker deepseek，Codex 座位加 maker openai。2026-11-09 实测 Claude Code 2.1.318 经 DeepSeek 官方 Anthropic 接口能答话，`modelUsage` 只有 deepseek-v4-pro。
## Heya 第二步：问你、计划清单、某单做完后（2026-11-08，）

用了两天 Running/Done 分组后定第二步：「问你」进 Needs you、做计划清单、定时只加「某单做完后」（「某个 PR 合并后」不做）；另报两件：有的任务点进去没有要老板做的事却挂在 Running，回答提问的回复框要能发图。

- Running 误判（查线上库副本，`agent_sessions.background`）：Claude Code 的 Artifact 工具发布网页后留一个「live updates for artifact <网址>」的后台监视进程，一直跑到网页下线；heya 只在后台命令跑满一小时（`SERVICE_AFTER`）才把它当常驻服务，所以发过网页的任务回报后还在 Running 挂一小时：（11-06 21:15 回报，挂到 22:15）、（11-07 13:04 回报，挂到关掉的 14:01）、（19:14 回报，挂到 19:42）。修法：说明里带 `live updates` 的后台项算服务（`background.ts` 的 `SERVICE_SAID`）；同期  已去掉「跑满一小时算服务」，只按说明和命令行认。顺带：iPhone 的「后台在跑」原来不排除出错的任务，出错又留着后台命令的任务在 iPhone 上进 Running、Mac 上进 Needs you，改成和 Mac 一样。用户反馈时（14:02）列在 Running 的  是真在后台跑基准，、 当时在干活，不算误判。不再按说明和命令行的文字认（ 的派单说明带「服务端」被当成服务、任务提前显示 Done），改看命令的进程有没有持续监听端口，Artifact 的 live updates 仍按名字算；见 `docs/app-api.md` 的 `service`。
- 问你：任务回报（去掉末尾「收工」和旧的「念：」行后）里有一行以「问你：」开头（任一行都算，代码块里的不算），算等老板回话（`report-parts.ts` 的 `asksQuestion`，前面的 `**`、`#`、`>`、列表号不算），和「要你定」一样进 Needs you（，手机不推送），老板在任务里说过话就移出；列表多一个 `asks`，Mac 行上写 Question，iPhone Needs you 那行标 Question、写「Has a question for you」，不放「按建议做」按钮。开场的回报结尾说明（`agent/task-paragraphs.ts`）：要老板回一句才能往下走的问题，第一行以「问你：」开头，一次只问一件；在几个方案里挑仍用「要你定：」。
- 计划清单：简单和复杂档开工用 `heya task plan "<第一步>" …` 报验收步骤（简单 3–5 步，命令最多收 12 步，小改动免），每做完一步 `heya task plan --done <第几步>` 必须三选一附验收（2026-11-18，）：`--check '<命令>'` 由 daemon 只读本任务当前会话记录，核对本轮计划报出之后 前台 Bash tool_use/tool_result 非 is_error（Claude，run_in_background 为 true 不算）或 function_call/退出码 0（Codex）；新版 Codex custom_tool_call 只接受可静态解析、恰好一次的 text(await tools.exec_command({...})) 调用，cmd 解码字符串字面量后原样匹配，结果只认唯一输出 JSON 的 exit_code 为 0，取 output 字段；多调用、动态值或解析失败均拒绝，原样命令和成功结果按调用 ID 配对，存脱敏命令和脱敏后的末尾 8 行（最多 4000 字符）；`--evidence <文件绝对路径>` 检查普通文件存在且非空并存路径；`--unverified '<为什么验不了>'` 记成没验并存理由。不附或混用验收拒绝。daemon 和 CLI 都不替任务执行命令。`reportedAt` 独立记录本轮计划报出时间，不随勾选改变。计划变了重报；闲聊、简单回答不用报。命令走 hook socket，只能报自己任务的（`hook-server.ts`），存 `agent_task_plans`（`store/task-plans.ts`，首次用到建表）。列表带 `plan: {done,total,steps}`（步骤含可选 `acceptance`，详情同样带），Mac 行上在状态字前写「2/5」小框、iPhone 行上写「2/5 steps」；任务页标题下列出清单，做完的打勾变淡，上面一行「Plan 2/5」加一条细进度条（参照 GitHub 任务列表和 Linear 子任务的进度：计数加细条，不用彩色）。没报过的任务什么都不显示。已验照旧勾选；显式没验仍打勾，勾和文字用次要颜色，文字后附「· 没验：理由」，完成计数不变，Mac 悬停可看验收命令/输出或证据路径，iPhone 点验收标签查看；旧步骤没有验收字段照旧显示。
- 计划的旧轮和叫停（2026-11-14，）：查了 11-09 以来 338 单，重报计划会整份覆盖，长任务进度从 5/5 倒回 0/4、前面做过的看不到；老板叫停的单子停在 0/6 像没做完；收工补勾只问 Claude 任务。改成：重报时旧计划存进 `agent_task_plans.earlier`（最旧在前，最多 8 轮；同样的步骤原样重报、一步没勾的不算一轮），任务页详情带 `plan.earlier`；`heya task plan --drop [<n>…]` 把步骤标成叫停（不写步号是剩下的全部），叫停的不算进分母、不算没勾、不让任务进「未完成」，接口多 `plan.dropped`；`--done`/`--undo` 会把叫停的步骤收回。收工补勾原想扩到 Codex 任务（codex 0.169 的 Stop 钩子同样收 `last_assistant_message`、认 `decision: block` + `reason`），没做：写了收工的任务漏勾不影响归类，只让进度数字少一格。跨机托管的任务只同步当前一轮，旧轮不带过去。
- 某单做完后：`heya schedule add --title … --after <任务编号> '<要做的事>'`，规则存 `{after: N}`，只跑一次。排的时候 N 要是开着的任务（`running`/`idle`）。「做完」是：N 关了或停了（找不到也算），或 N 待命、排定之后有一条正常回报（不是出错，也不以「有问题：」开头）、这条回报不要确定或回话、排定之后更早的回报若问过老板，老板已在任务里说过话、后台没留着在跑的活（`schedules.ts` 的 `afterDone`）。到点和别的定时一样投回排它的任务（关了就给主会话），正文前写「任务 #N「标题」已做完回报。」或「已关闭。」。审批卡、`heya schedule list`、Discord `/tasks` 写「任务 #N 做完后」；Heya 任务 N 的页面在清单下写「Then · #编号 标题 runs once this is done」。
- 回答提问能发图：`POST /api/questions/<id>` 收 `attachments`（只配文字回答和计划的「Revise」），分身收到的回答在文字后附 `[老板发来的图片] <路径>` 行（`channels/app/questions.ts`）；Mac 卡片在输入框左边加回形针、可粘贴，iPhone 加回形针（相册），上面一排缩略图。只发图不写字时回答写「（见附图）」。已结束的卡片补答只收文字。跑在另一台 Mac 上的任务读不到这些图（没做）。

任务回报（2026-11-10）： 曾要求看完才进 Done， 改为做完直接进 Done；现已整条删除待看层、任务 `review` 字段和 reviewed 接口，未打开的新回报仍按已读机制展示。

## 每轮报去向（2026-11-17，老板决定）

- #1383：仅请老板批准审批卡、评审卡、推送卡或合入卡的 ask/do，按本任务及后代当前的待批状态显示「需要你」。卡已处理后，有活动按原规则显示「进行中」，否则按原有等待证据归栏，无其他证据时显示为 `waiting/approval-reported`。子孙没有处于 running 的任务时，距最近回报、去向、活动或本任务及子孙的审批卡决定／plan 提问卡答复满 30 分钟回到 `you/halfway`，不触发去向追问。普通问答、操作请求和错误照旧。`heya task end ask|do --item` 拒绝只要求批卡的事项，提示等待时改报 external（本任务或后代的当前审批卡及 plan 提问卡可与定时、后台活并列作为依据），已做完则报 done。

老板决定 Heya 的分栏改成「每轮结束任务明确报去向 + 进行中只看事实」：任务自己说这一轮停在哪，heya 不再靠猜计划和文字决定它是不是做完了。

-：`heya task end done` 在当前计划还有既没做完也没叫停的步骤时拒绝并列步号；全部做完（含显式没验）或叫停才放行，未报计划的任务照旧。这里只限制显式命令，原有文字兜底和 ask/do/external 规则不变。
- 命令：`heya task end done|ask|do|external [一句说明]`，由任务在自己的会话里跑，经 `cli.ts` → hook socket → `hook-server.ts`，只能报自己任务；`task` op 的 action 是 `end`。去向：done 这轮做完了、没有要老板做的；ask 要老板拿主意或回一句；do 要老板本人动手；external 在等外面的结果。Claude 报 `external` 时允许后台活稍后由 Stop 登记。显示时有本任务未完成的自有定时、会话非 service 后台活或本任务及后代的当前待批卡才有效，包含跨机远端后台；三项都没有则回落到报告文字判断。Claude 写入 external 时若三项都没有，仍接受并提示排复查定时或自己部分做完改报 done；本机任务追问当前轮被作废的 external 时引用原说明（空说明不引用）并解释这条不算数；跨机执行端只转发有效去向。等别的任务接手或等人回话等没有后台活的等待应排复查定时，或自己部分做完报 done。
- 存 `heya.db` 的新表 `agent_task_destinations`（`store/task-destinations.ts`，首次用到建表；`Store` 上只留委托）：任务号、去向、说明、时间，以及它属于哪一轮（说这话时该任务最新一条未撤回请求的 `rowid` 和请求号）。老板发话或任何新一轮开始（该任务有比它新的、未撤回的请求）后这条去向不再算。旧库第一次跑这份代码时在 `agent_task_columns_switch` 记下切换时间；切换时间之前的回报不追问，按旧规则（文字识别 + 计划没勾完才追问）判，避免上线时把所有旧任务一起叫醒。
- 分栏（`channels/app/task-columns.ts`，`openTaskColumns` 和 `taskFacts` 两处取数一致）：closed、card、error、stuck、reopened、long-command、quiet-stuck 保留。进行中需要最近 30 分钟的事实：新步骤、已开轮、非服务后台项启动或有 CPU／输出变化，或有子任务实际在跑。执行中没有近期动静且没有后台活时进需要你，提供处理动作。后台活没有近期活动证据时先归在等别的，Heya 先问任务，追问确认送达且发出满 30 分钟仍无回报才归需要你（long-command）。等目录及仅等待的子任务归在等别的；重复定时、等待祖先的定时及无法确认规则的跨机定时不提升父任务。其余按有效去向：done→done，普通 ask→you/decide，普通 do→you/do，有没到点的自有定时→waiting/scheduled（external 报的就是它；排在 done 前面，写了收工但还排着定时的照旧算在等）；ask/do 只在非执行中、老板没再发话时占 you 的位置。老板在回报后发过话、最新一条是通知不是回报、或还没有回报的，没有去向时照旧规则（只有计划没勾完才追问）；Heya 自己的追问不算老板发话，追问那一轮什么都没回的，30 分钟后进 you/halfway。去向记在说这话的那一轮（请求已送进会话的那批），老板在这一轮当中补的话还在排队，算下一轮，不会沿用这次报的去向。命令报了 done 或 external、回报里却有「要你定 / 问你 / 要你做」的，按回报里的问话算。「问你：」后面换行再写问题的也算，下面紧跟的是引用块就不算。`settled.ts` 里，报过 done 之后被一条通知叫起来、什么都没回的任务，照旧按它的回报和计划判停稳。体检（`openTaskColumns`）读只读库，不建表不写切换时间：没有切换时间时所有回报都按旧规则。
- 闲置任务的有效 done 比某后台项最后动静更新时，分栏跳过该项，新的后台活动照常参与。跨机追问缺启动确认时，已有收存回执按收存时间，无回执按转发时间，满 30 分钟后作为追问计时的兜底；仍有送达超时证据时沿用原来的送达分栏优先级。
- 排队未送达（含追问未送达）不算进行中：归 waiting/undelivered；从原请求入队起满 5 分钟仍没进会话则进 you/undelivered，已经到执行电脑而没进会话则进 you/stuck。该条消息超时可盖过前一轮或后台活的执行状态，例外是当前轮仍在执行且最近 30 分钟有新步骤或后台活动、投递也没失联：这时留在进行中（界面照常显示排队），等这一轮安静下来再按超时进需要你（2026-11-30 #1448，老板决定）。后台每秒的 tick 唤醒路由器，空闲且没有 sending/sent 请求时，对已超时的排队请求自动放开队列并尝试送入一次，记下重送时间，之后重新等满 5 分钟才按原原因升级（#1452）。自动操作不会打断已有轮次。列表给 waiting 栏里原因是 asking / undelivered 的行带一个只有 `title` 的 `waitingFor`（`task-waiting.ts` 的 `waitingNote`），现有 App 不用改就有一行说明。
- 没有有效去向时按兜底顺序：先看回报文字（收工→done；问你：/要你定：→ask；要你做：/没点的交给 Heya→do；有自有定时→external），`report-parts.ts` 的识别保留，排除空的「问你：」和 `~~~` 围栏里的误判（ 改为允许行首 `> ` 请求）；都没有时系统自动追问一次（有没有计划清单都适用），追问话术教任务用 `heya task end`。追问通常在「送达并开始执行」后算问过，缺确认走上文的兜底。未送达会重试并占着 `HALFWAY_AT_ONCE` 名额。若追问记录已撤回，释放名额，仍消耗本段的一次追问，从原发出时刻计 30 分钟；问过之后新回报仍没有去向→you/halfway「停了没说原因」。追问期间按事实：在执行是 running，未送达是 waiting。删除「回报后 10 分钟没被追问就直接进 you」（`HALFWAY_ASK_LIMIT_MS`）。
- 跨机（`computers/handoff.ts`）：`forward` 对请求和任务状态的写法不变（请求标 answered、任务标 running，重启恢复和收回任务都靠它），另用新表 `computer_forwarded`（`computers/forwarded.ts`）记每条转发走到哪：待送达（outbox 里没被对方收下）、已送达（flush 的 ack）、执行端确认该请求在跑（state 快照的 `startedRefs`）、已答复（报告里的 `done` refs 、状态快照的 `endedRefs` 或 `message-refused`；旧版快照沿用整单状态）。分栏对跨机任务只在「状态 running 且转发的话已确认开始（或没有在途的转发）」时算真在执行。被转发未答复的追问占着 `HALFWAY_AT_ONCE` 名额，直到答复或明确失败；对方收下但满 5 分钟仍没进会话时，若执行端为空闲且声明支持无打断的 queue-now，发起端每 5 秒的跨机 tick 检查超时并自动发一次，执行端在路由队列内重新核对空闲与在途请求。自动重送后再等 5 分钟才进 you/stuck，旧对端沿用首次超时，outbox 仍按原规则重发；发出一小时还没下文的追问（本机排队进不了会话的也算）不再占名额（`SLOT_HOLD_MS`），免得两条没着落的追问挡住所有追问。执行端的回报不带 ref 时只把开头那条转发算已答复（旧版本的开头不带 ref），不动老板后来发的话。执行端报的去向随回报带回发起端，按回报回答的那一轮存下；执行端还在跑的定时随 5 秒状态快照带回（`computer_task_steps.scheduled`，external 在发起端据此及同一快照的非 service 后台活算数）。老版本对端不带去向时走文字兜底。
- 任务说明（`agent/task-paragraphs.ts`）加报去向的规矩：每轮结束、写最终回复前跑一次；本任务或后代有待批卡即可报 external。Claude 会话中派了执行方或后台命令在跑也可直接报；两者皆无时先 heya schedule add 排好再看的定时。Codex 的 Stop 不登记后台活，报 external 需要当前待批卡或未完成定时。列表、停稳与跨机回报共用 `agent/task-background.ts` 读取后台事实，电脑目录判定失联时不计远端后台；旧库缺相关表按无后台处理。「收工」「问你：」「要你定：」「要你做：」的写法和按钮保留。`settled.ts` 改看去向：有效去向 done 才算停稳的主路径；没去向时走兜底，漏识别的问话不得算停稳（不再自动关单，`auto-close.ts` 已删除）。`channels/app/tasks.ts` 的 `incomplete` 改看有效去向（done 才解除没勾完）；`displayState` 是没有 column 的旧 App 用的，含义不变。

## 任务工作档位

开场合并回报去向和收工条件、卡住时的处理和语言说明，保留授权、隐私、删除暂存、只读、上线核实和仓库对齐要求。用户亲开或在普通任务发过话后，已登记且未停用的座位都可点名，仍受锁定、暂停、隐私和各项审批限制。

- 开工用 `heya task tier small|simple|complex "<一句理由>"` 自报，按实际改动范围分档。CLI 经 hook socket 报自己的任务，`store/task-tiers.ts` 懒建表并存最后一次的档位、脱敏理由和时间。
- 小改动自测后回报测试结果，免计划、评审和证据页。简单档先读代码定做法，报 3–5 步计划、评审一次（无座位就自查并说明），改了代码附证据页。复杂档先交确定验收标准，从零做大模块先比两份设计并保存设计，再报计划、实现和自测。必须换模型厂商评审，用户确认后再合入上线，改了代码附证据页。高风险模块一律走复杂档。
- `heya task tier` 输出步骤细则，`tier-small`、`tier-simple`、`tier-complex` 可由人设覆盖。历史、网页、设备、另开、定时、补话、交接、改版、调研、创作和计划的细则由 `heya task rules <主题>` 输出。锁定仍执行原有保密规则，异厂商评审只能在锁定范围内安排。
- Stop 对 small 免证据页检查；记录到高风险改动路径时沿用单次退回，要求重报 complex。未报档位沿用旧证据判定。所有档位已有未完成计划时，仍不能报 `task end done`。
- App 列表、详情和列表 SSE 带可选 `tier`，本单只做服务端字段。

## 任务个人习惯的归属（2026-11-12， 第一段）

本单把上文风险分级、评审口味、详细回报/朗读风格和个人仓库授权迁到本机私人层，中性默认不带；要你定、问你、成果、收工以及开单/派单/锁定/隐私关卡继续由核心说明。2026-11-13 用户明确决定去掉默认的旧称呼兼容：不再硬编码识别「老板」「主人」，仅识别中性协议名、当前称呼和本机实际保存的历史称呼；新写标记取配置称呼。旧记录正文不删除。完整格式及迁移边界见 [本机私人说明](../proposals/personal-layer.md)。

## 派单新流程：先只记不拦（2026-11-14）

派单新设计（主导带队、干活交给别人， 的设计网页）分步落地，这是第一步：把动手前的检查装上，只记录「按新规矩这一步会怎么判」，不拦任何工具调用，不改派单、选人、评审守卫、隐私扫描的现有行为。跑一周看数字，再决定后面几步怎么上。

- 开关是标记文件 `$HEYA_HOME/agent/shadow-on`，在就是开：`heya shadow on|off`，不用重启，默认关。关着时钩子进程发的请求、后台的答复都和原来一样，不建表。
- 认动作在钩子进程里做（`src/agent/shadow-act.ts` 的 `classifyCall`，纯函数）：大多数工具调用本来就只在钩子进程里判，后台只收到一行摘要，所以新加的 `shadow` 一段只带类别（动作、是不是只动了笔记、认不认得出、派给谁、是不是子代理）和一行给人看的话（Bash 取 AI 自己写的用途说明，改文件取文件名，不取命令正文），随进度请求（没被守卫拦的）或审批请求（被拦的、锁定任务的）带给后台；审批请求本来就带整条命令，这一点没变。命令拆分用守卫的 `simpleCommands`，包装命令自己剥（守卫的 `commandTexts` 是往严里猜，会把 `sudo cat scripts/install.sh` 认成执行脚本），只认程序位置上的词（查看、搜索带脚本名的文件不算执行），`merge --abort` 这类不算，重定向写文件另外扫。
- 动作类别九种：改文件写代码、删除、推送、合入、上线重启、对外发、付款、派单、其他；一次调用有几种时都记，取最重的当主类别。删临时文件不算删除；删 git 工作树里的文件算改仓库（能找回），不算删老板的文件。认不出会不会改东西的（内嵌脚本、脚本文件、看不出按的是什么的浏览器点击、读不懂的命令）记其他并标出。
- 后台这一头是套在钩子入口外面的一层（`src/agent/shadow-hook.ts` 的 `shadowed`，`src/daemon/index.ts` 接线）：先照旧答复，答完再落库；它出什么错都只写一行 `shadow-error` 日志（只记错误种类）。轻量模式在 `src/core/tools.ts` 的 `beforeTool` 里，审批有了结果之后调一次 `lightShadow`（按真正执行的 argv 认，被拦下的记 `ran=0`），同样包在 try 里。`hook-server.ts` 的判断代码没有动。
- 判断（`shadowVerdict`）四种：照常；该派出去（主导自己在改，改的不是笔记、说明、临时文件，老板也没让它自己改）；该有评审（合入、上线、推送之前这个会话没派过评审，用户说了也要有）；该等老板（对外发、付款、删老板的文件，老板没说过）。「老板已说」三种：原话点到了这类动作（按关键词，取这个会话里老板最近 30 句；点到哪类只管哪类，说了「你自己改」不管同一次调用里的对外发）、这一轮回的是「按建议做」这类同意、在审批卡上批了（后两种管整次调用）。
- 是谁在动：主聊天和任务的主线程记主导，主导的子代理记执行。派出去的座位（aiw）自己的工具调用不经过 heya 的钩子，看不到，只记得到派给它的那一次派单（只读派单或派给评审座位的记「给评审」，别的记「给执行」）。后面要拦「执行碰工作单以外的东西」，得先让座位的调用经过钩子。
- 存储：`heya.db` 新表 `shadow_calls`（`src/store/shadow.ts`），首次记录时建，留 60 天；不存命令和内容，只存类别和上面那一行给人看的话（脱敏过，锁定任务的不留）。旧代码不认识这张表也不受影响；回退先 `heya shadow off`，要删表 `heya shadow drop`（只有老板，在关着时）。任务卡不读这张表，显示不变。
- 失败的不算：订了事后钩子的会话（本机 Claude 任务会话），`PostToolUseFailure` 时钩子报一声，那一行标 `failed`；`bin/heya-hook` 只在开关开着时为它起 node。主聊天和 codex 会话没有这个钩子，失败的标不出来。被守卫拒掉的标 `ran=0`。
- 两个基线不另记，汇总时从现有记录算：停下来问老板 = 审批卡（建到批）、提问卡（建到答）、任务回报里写了「要你定／问你」的（回报到老板在那一单里下一次发话）；一件改动从开口到做完 = 一单的第一条说明或老板在这一单里的一句话之后动过文件、合入、上线或推送，到最后一次这类动作之后的第一条回报。
- 汇总：`heya shadow summary [--days N] [--json]`（只有计数，谁都能看）、`heya shadow list [--days N] [--verdict …] [--limit N]`（逐条，带摘要，和 `heya history` 一样只给老板和私密座位上的主聊天，锁定任务的不列）、`heya shadow status`。
- 返工率：`heya shadow rework [--days N] [--json]`。一件改动（切分在 `src/agent/shadow-changes.ts`，和基线二共用）交回报告后，老板在同一单里的下一句话交给本机 Claude 命令行的 Haiku 归类：fix 明确返工、polish 嫌效果要改、other；只说同意的不送模型，锁定任务不读不送，送之前脱敏、截到 300 字。结果只按请求编号存类别到 `$HEYA_HOME/agent/rework-labels.json`（不存原话），判过的不再送；模型不可用时照样出数，写明还有几句没判、下次补。按主导自己做、自己做＋评审、派出去、派出去＋评审四组出「要改」（fix＋polish）和「明确返工」的比例，两台电脑各自跑各自的库。权限和 `heya history task` 同一条：老板、私密座位上的主聊天和任务能跑。依据：2026-11-22 在 example-mac-a 8 天数据上人工盲判 227 句，Haiku 对「要改」一致约 86%、两组结论和人工相同；fix 和 polish 的界线只有约 58% 查准，只作参考。
- 已知的不准：没有风险等级，「该有评审」把低风险的也算进去，是上限；推送不分私有和公开仓库；主导用 Bash 改文件只认得常见写法（重定向、`sed -i`、`cp`/`mv`、git 提交类），脚本里改的认不出；轻量模式没有用户原话可对，只认审批卡上批了的。

## 工作单与主导不动手（，默认关闭）

第三步（派活时挑人）：开启时新建任务不跑 classifyWork/startKind/noteKindLater；显式 allow 原样记作点名。关闭时仍走旧创建和守卫路径。新流程按同一个顺序挑人（任务名单 → 规则 → Agent 页），已登记、启用、未暂停与锁定准入仍检查整条链。

先 `heya task order`，再 `heya task pick [--order N] [--dir <派单工作目录绝对路径>] [--need write,image,shell,socket,screenshot] [--review]`，最后点名 aiw。选谁只问一个选择器（任务名单 → 派单规则 → Agent 页该栏的首选和备选），风险不决定选谁；不填 need 时执行默认 write，评审默认只读。能力未核实不冒充具备；底线开时评审必须与工作单实际执行异厂商，无执行记录时不猜。用户点名优先且不悄换，仍受硬限制。

 起「一件活交给谁」只有一处（`src/team/pick.ts` 的 `resolveLane`）：任务自己写明的名单（该栏）→ 命中的派单规则（种类 + 栏）→ Agent 页该栏的 primary → backups（agent_choice `lane:change|check|research`）。那一栏是「主 Agent 自己做」或没有可用项时，回「没有可用的别家座位，按 heya task self 自己做」。pick 返回首选和后面的备选（最多 3 个）。只有座位不可用（暂停、停用、额度或运行出错、准入不过、所需能力不具备）或同一条验收两次不过才往下换；追加仍交回同一执行。原来的 strength 1–3 档和省钱/均衡/效果自动排名已删除；风险不再决定选谁，只留给出不出评审、高风险要不要审批。

评审（`--review`）的候选来自 `lane:check` 的顺序；「换一家检查」这条底线开时，评审方厂商必须已核实且不同于执行方，执行方取该工作单最近一次非评审运行，拿不到时明确回「缺执行记录，用 --order <执行单号> --review」。底线关着时不比厂商。

 派单预检：上述硬过滤和历史往后换的边界保留；工作单做什么、从哪下手、验收三字段的明确环境要求由 `team/work-preflight.ts` 规则表识别。在可选范围内稳定地把全部满足的座位排前，再取三个；没有完全满足者仍给候选。`preflight` 返回每个候选的 unmet（含未核实能力），无特殊要求和只读评审返回空数组。只读评审不继承执行方的构建、交付和提交义务。

：预检识别到 git 提交需求且为写单时，按候选座位决定 `--worktree`：`kind=agent_use` 不支持此参数，始终不加。每次 pick 只探测一次 Git 状态，比较 `git rev-parse --git-dir` 和 `--git-common-dir` 的绝对路径来识别已有工作树（含任意位置、子目录和软链），已有树不再创建。非仓库、HEAD 无提交、Git 失败或超时都不加，并把 git 提交列为 unmet 交主导补做；主目录有未提交改动（含未跟踪文件）或工作单指定提交分支时不加，preflight 说明原因。探测至多两条 Git 命令，每条 250ms 超时后 SIGKILL，不刷新索引；无 git 需求、只读和评审不探测、不带参数。此标志不代替座位的 git 能力声明，不改变守卫或批准条件。健康读取优先使用 `app.aiwState`；未配置先认 `AIW_STATE` 环境变量，再按显式 `aiwBin` 的真实安装位置、安装根目录内的 `aiwConfig`、未指定 bin 时找到的 aiw 程序依次定位 `<aiw>/state`，核对 `bin/aiw`、`seats.json` 和状态目录，避免把 HEYA_HOME 下运行表旁的目录误认作安装。显式 bin 无法定位时不换另一套程序；显式 state 或环境目录不回落。pick 返回 `healthSource`，message 写明配置、环境或自动定位来源，找不到注明未核实。

aiw 按约提供默认网络、可写 `$AIW_SCRATCH` 和 `--deliver <目标目录>` 沙箱外交付；`pick --no-net` 保留关闭网络的约束。只有明确写入成果的目标才生成 deliver，读源码路径不算；多目标只自动交付首个通过检查的工作区外目录，其他仍检查。截图、浏览器、iOS、本地构建、git 提交和 socket 必须有相应座位能力，不能从 shell 推断。均不满足时低/中风险以 saveOrder 新版本追加主导补做说明，旧导出留存；验收字段不变，避免重置失败历史。commands 使用新版文件，重复 pick 同一说明不再升版。高风险（含风险下调待批准）不改版本和正文，仅 preflight 的 message 提示主导补做，避免已批版本失效。缺项合并按规则表顺序；排序换人保留原失败理由，并追加被换候选缺哪项。交付检查复用 pick --dir 的 HEYA_HOME 检查，按请求路径和解析已有祖先后的真实路径拒绝 home 本身、home 外、/dev、borrow 的 PRIVATE/SENSITIVE 和自动执行位置；原文件与推断目录都要查。被拒目录始终为 unmet，不被 outside 能力抵消。此项不改批准、锁定或守卫的放行条件。

write 能力以当前名录和有效运行行的只读/文本/工作区限制共同判断；shell 还检查已知 CLI 配方的工具白名单。image 认有效运行行里显式的 `capabilities`；`kind: cli` 且 codex/claude 可执行（adapter 为 codex/claude、`bin_env=CLAUDE_BIN` 或 `bin` 是 claude）、模型厂商为 openai/anthropic 的座位也视为具备。socket（能跑本地 Unix socket 测试）、screenshot（能开模拟器或截图）只认显式 `capabilities`，缺失时排除原因写「没有座位声明能跑本地 socket 测试/截图」。不按模型名字猜其他能力。不修改 aiw 配置或隐私扫描来补证据。执行记录由主导运行后上报，不把推荐误记成已经执行。

座位健康：pick 读 aiw 状态目录的 `breaker.json`（座位 → reason/until，until 为秒级时间戳，未到期即熔断）和 `seat-ledger.jsonl`（尾部 256 KiB，本机 24 小时内）。熔断中的座位跳过；按 `actual ?? seat` 看本机所有任务的运行，最近连续 ≥2 次没做成（kind 不在 `ok`/`interrupted`/`locked`，或 rc 非 0）且最后一次失败在 30 分钟内的座位跳过到那次失败后 30 分钟，期间一次 `ok` 即恢复；同一 provider（只认 aiw 表行显式写的 `provider`；没写的不按工具来源 vendor 分组，免得把同一 CLI 下不同模型后端的座位一起跳过）把各座位的运行合成一条时间序列：最后一次失败之后任一座位有 `ok` 就不跳过整个来源；只统计最近一次 `ok` 之后的失败，仍要求至少 2 个不同座位、合计 ≥3 次且最后一次失败在 30 分钟内，这时整个来源一起跳过同样时长。跳过原因写进 `excluded`，括号里是该来源最后一次失败的实际 kind，例如「来源 workbuddy 最近连续 3 次没开工（timeout），跳过到 21:40」。

排除原因（， 后）：pick 结果带 `excluded`，逐个记下顺序里每个被跳过座位的原因（暂停/停用、不能派到该座位、熔断或连续失败、未登记、隐私、缺哪项能力、底线开时评审须异厂商（缺执行记录或同厂商））。候选为空时 `message` 按原因归并写每类座位数及前几个「标签（座位）」，候选非空时只写排除计数摘要。用户点名的座位用不了时不替换，`excluded` 写每个点名的真实原因（没登记的名字也写），不在第一个失败处停下。不再有强度、偏好上限、free-only 额度和逐档放宽：顺序只来自任务名单 → 派单规则 → Agent 页。往下换只有三种：座位现在用不了；同一条验收两次不过，换到它后面的下一个；上次执行现在用不了，也只往后换，不退回它前面的座位，后面没有就自己做。评审的顺序不看执行的失败历史，执行记录只用来比厂商和带附件。任务名单里「这一类这次不用」（`lane=none`）存成空字符串，和没说（null）分开：前者到此为止，后者往下问规则和 Agent 页。

运行结束登记 `heya task order --run N --seat <实际座位> --run-id <aiw运行目录> [--dir <绝对路径>] [--review]`，验收后 `heya task order --result N pass|fail [哪条没过]`。每次运行只记一次结果，同一请求重复提交幂等；不同结果拒绝。执行和评审分别记录，验收默认记在最近一次非评审运行，评审结果用 `--result N pass|fail [哪条没过] --review`。同一执行、同一验收内容下同一条两次 fail 才往下换；pass 清除此前失败，换执行重新计数，不跨工作单统计。不按结果学习或调整全局排名。

 运行结束登记成品版本：`heya task order --run N --seat S --run-id R [--dir <绝对路径>] [--review]` 在登记时取派单工作目录（缺省为 `task.cwd`），`--run-id` 仍是运行目录，不能用来推断成品位置。Git 只记完整 HEAD 提交号，不含未提交或未跟踪改动；只读探测限 1.5 秒，超时 SIGKILL。非 Git 目录按排序后的相对路径、长度和内容累积 SHA-256；不跟随符号链接，只读普通文件，跳过 `.git`、`node_modules`、`.heya-order-*`，上限 4096 文件、8192 枚举项、64 MiB、64 层。Git 无 HEAD、读取失败、无普通文件或超限时，登记「无法绑定」及固定原因，不阻止登记。`task_order_runs` 可空列懒加，旧记录不补；重发和 `--result` 都不改快照。CLI 列表带完整版本，Heya 任务详情的 runs 带短版本，展开工作单可见。

任务主线程守卫识别 merge/cherry-pick、push 或 deploy 时，在原规则放行的路径上做只读比对，不依赖影子开关。用本任务按运行登记顺序最近一次通过的评审，没有通过的评审才取最近通过的执行；选中的记录没有 Git 版本（含目录摘要或无法绑定）就静默跳过，不翻找更老的通过记录。Git merge/cherry-pick 比明确可解析的来源引用（支持 `git -C`），push/deploy 取动作目录当前 HEAD；`gh pr merge` 限时查询 PR 当前 head。比对用本机可核的 Git 对象，远程任务、动态/不支持的引用、本地 Git 动作在该仓库找不到评审提交及无法解析当前版本时静默跳过；PR 查询已核实 head 但缺本地提交对象时仍报两个短号，提交数标未核实；不执行原命令或补 fetch。复合命令按执行前的状态检查，无法预测命令中途改变的 HEAD 或之后的远端状态。取两个提交相对同一 main 引用各自合并基的完整二进制 diff；两段都非空且 `git patch-id --stable` 的首列相同才静默。文本补丁忽略 hunk 行号、`index` 行的 blob 号和空白；上下文行的非空白内容变了仍算不同。否则只附加「评审过的不是这一版：评审 …，现在 …」，带短提交号、`评审版..现在版` 多出的提交数及最多 5 条脱敏提交标题（拿不到数量则标未核实）。整个比对限 1.5 秒，不拦截、不替代原审批，也不修改工作单或结果。Claude/Codex 经 PreToolUse 附加上下文；原生直连在命令结果中附提示。

有执行记录的追加优先回原座位；两次失败换到顺序里的下一个并提醒带上原运行输出；额度/运行错误也往下换。当时没有可用座位就 self。当前 aiw 没有点名运行会话续接入口，输出退化写法：daemon 将上次输出导出到工作目录的 `.heya-order-*.md`，pick 直接给出带可用 `--attach` 路径的命令；导出失败仍返回 candidates 和不带 `--attach` 的命令，附 `attachmentError` 与具体原因（`note`），不给带失效附件的命令。不得把 flow resume 当模型会话续接，提案见 `docs/proposals/aiw-resume-949.md`。

跨工作区派单（2026-11-16 修正）：`pick --dir` 接受已存在的绝对目录，显式指定时拒绝 HEYA_HOME 及其子目录（包含符号链接别名）；不传时仍沿用已登记的 `task.cwd`。附件导出与输出的 aiw 工作目录使用同一个目录，目标目录同样参与 localOnly 挑人限制。导出记录在独立懒建表 `task_order_attachments`，绑定任务、orderId、runId、规范化路径与 SHA-256；复制前核对工作单属于该任务、运行属于该工作单，源路径必须等于该目录下按编号生成的导出路径。旧表首次导出时加可空编号列，未补齐编号的旧记录须重新 pick 导出后才能用于复制。只导出符合 aiw 实际限制的 UTF-8 普通文本（无 NUL、≤200,000 字节），不覆盖不同内容或符号链接。

导出时向 `git rev-parse --git-common-dir` 下的 `info/exclude` 追加 `.heya-order-*`（已有则不加，保留其他规则，普通非 Git 目录不追加）。`inspectWorktree`、清理前最终复核和 repo-sync 也排除未跟踪的同名前缀导出文件；已跟踪文件的修改仍算未提交。pick 与派单守卫共用目录占用判断：写单目录被其他开放且非自由任务占用时，pick 说明任务编号和标题，建议独立工作树或 `--ro`；守卫仍负责阻止实际写入。

威胁边界：导出表用于防止误用和内容变化，不提供对数据库写入者的来源鉴证；能写 heya.db 的会话不在防护范围内。提示只称「内容未改」，不称「已核验」。

漏传 `--dir` 后改派单目录时，守卫在准入和目录占用检查后，将本任务已登记且摘要未变的目录外附件（绝对路径或相对派单工作目录的路径）复制进新目录，返回 `dispatch-shape`、`executed=false`、具体路径替换表及一次仅修附件路径的 repair。现有 hook 不支持替换 shell argv，aiw 又拒绝目录外绝对路径，因此当前调用不执行；主导按提示仅替换已复制附件的 `--attach` 路径再派，完整重走隐私、锁定、暂停、工作单及审批检查。后续 pick 应带 `--dir`。没有导出记录的旧文件须重新 pick；跨任务、改写、符号链接、同名冲突不享受此修正。复制只写本地工作单附件，不发送内容，也不代表审批通过。

`heya handsoff on|off|status` 管 `$HEYA_HOME/agent/handsoff-on`，无需重启。只为本机执行的新任务登记是否参加，旧任务不补登记；跨机转出的任务不拼 HANDSOFF_PROMPT，由执行机器自己的开关决定；关闭时不拦，重新打开时已登记任务继续参加。沿用影子的动作分类，只拒绝应该派出去的改动，不结束任务，不代替原审批和隐私门禁。老板授权按关键词，只取当前在途轮次的原话；没有在途原话时取最近一条，不再扫历史 30 条，也不把助手写的首条任务说明当授权。

`heya task order --do <做什么> --not <不做什么> --where <文件和现状> --accept <验收命令或证据> --risk low|medium|high [--id <编号>]` 写工作单；无参数列自己的工作单。每任务多张，带 id 更新版本。说明文件在 `$HEYA_HOME/agent/orders/`，创建和更新打印 `#id vN 路径`，供 aiw 派单；CLI 列表保留编号、版本、要做什么、风险、路径及运行记录，不带正文。成功更新后删除旧导出。仅开关打开且任务已登记时绑定工作单；高风险审批卡正文只说关键话：一行「派给 <座位> · 目录 <目录>」，再写「做什么」（约 80 字）和「不做什么」（约 60 字），风险被下调时单独一行；不写工作单头（标题已写编号和高风险）、从哪下手、验收和批准沿用说明，卡首摘要也不重复「做什么」。批准后仍开启才重核工作单版本与正文。原有接收者、配置与隐私审批复核不受开关影响。工作单是独立懒建表，旧代码忽略它。高风险工作单正文在「验收命令和证据」之后、「结果」行之前自动加「## 反方审视（评审时做）」：评审先假设改动是错的，站在最强反对者的角度找能推翻它的证据、反例和边界情况（含对其他模块的连带影响），每条写能复现的步骤或代码位置，找不到也写清试过哪些角度；写代码的一方交付前也按这一节自查。按生效风险判断（`riskFloor` 下限算在内），high 下调成 medium/low 时正文仍带这一节，中低风险不加。

高风险工作单批准复用。批准绑定任务、工作单号、版本、风险、正文内容摘要和派单工作目录（相对路径按 hook 的 cwd 解析，再取真实路径）。换目录重新出卡；符号链接目标在审批期间变化也拒绝。不绑定座位、超时、`--no-fallback`、`--attach` 等其他参数，同版同目录换座位或重派写单不再因工作单弹卡。只读评审不用工作单批准（2026-11-17，老板在  同意，）：命令带 `--ro` 或 `--text`，或点名座位在生效派单表里的行是 `force_mode` 为 ro/text、`ro_only` 为 true、`require_no_tools` 为 true 时，高风险工作单不再出卡，也不绑定或消耗工作单批准；时间线记「只读评审，不用批」，日志写 `order-readonly-skip`（任务号、工作单号、座位，不含正文）。判定只认解析出的派单参数和生效表行：说明文件路径或附件名里出现 `--ro` 字样不算，多座位、flow、子 shell、解析不出的命令一律按写派单处理；单条派单后面接 `| tail` 也算只读（含 aiw 自身的 `2>&1`），接别的程序、别的命令或写文件的重定向仍按写派单处理。隐私和附件扫描、任务锁定、暂停、派单开关、座位准入（含评审须异厂商）及其他守卫仍先照常生效，该拒的照拒、该出卡的照出卡。任务时间线记「沿用工作单 #N 的批准（vV）；沿用的是工作单正文和目录：<目录>」，明确编号是工作单号；审批卡上不再写这句，附件照旧扫描。

沿用只适用于整条命令就是这一条顶层简单 aiw 派单：`aiwCalls.commands === 1`、一条派单、`top === 0` 且按原样写。夹带 `;`、`&&`、管道（包括 `| tail`）、子 shell、后台执行或重定向都不沿用，按原审批路径出卡；原门禁拒绝的形状仍拒绝。绑定工作单的路径，无论座位私有与否、隐私遮罩是否开启，都检查单条派单、第一段、按原样写，并核对导出文件内容。私有座位也扫描工作单和附件中的密钥，个人信息仍按原私有座位规则处理；遮罩开启时保留原有遮罩与等价正文校验。其他守卫、接收者、暂停、锁定、目录和隐私门禁照常生效；命中 aiw 的私有守卫规则时不沿用，每次仍出卡。

改版、正文变化、风险升高须重新批准；不能借用其他任务的工作单。风险另存 `task_orders.riskFloor` 下限，更新版本不能自行降级；high 改成 medium/low，仍按 high 出卡，卡上写「风险被下调，按原等级」。拒绝、过期、未消费或审批后复核失败都不接受降级，继续改版也保留原等级；用户批准降级卡且复核通过后才把下限改为新等级。每次仍用 `dispatchOrders` / `ordersUnchanged` 核对当前导出路径、版本、风险、正文与目录。

`task_order_approvals` 独立懒建表保存工作单与审批的关联；只有原命令一次性批准已消费、全部复核通过且开关仍开启，才留下可复用批准，重启后仍可使用。有效期到任务关闭或停止为止，重开不继承；懒建表同时安装任务状态触发器，关闭/停止在同一事务中删除该任务的关联，包括未完成审批，避免旧卡在重开后恢复批准。后续同版再有审批时（包括换目录），以最近一张为准，老板拒绝同版后不能沿用更早批准，过期、未完成或复核失败也一样。命令审批历史的清理不影响仍开放任务的有效批准。开关关闭完全不读工作单批准，也不新增长期许可。旧库无记录或记录未绑定目录时须先批准，不从历史命令推断许可；第一次绑定时增加可空 cwd 列，旧记录不能匹配。旧代码忽略新增字段与表，但回退前应关闭 handsoff，避免旧逻辑重新放宽批准边界。验收在 `test/task-orders.test.ts`。

**任务提示词：具体动作授权（ 全量复盘 C05，）**

- C05 复盘后的两条提示规则，把「是否有具体授权」和「是否在本轮说过」分开。合入主线、上线、发布、对外发送、删除老板的文件或数据、改变对外名称或地址等动作，先核对具体动作、对象和范围；只在缺授权或越界时确认。先完成已获准且不依赖回答的准备工作，停在该动作之前结束本轮。同一动作已有能完整表达的审批卡时只用该卡，不另问一遍；其他门禁照常。
- 选设计底子或方案只批准建议明确写的范围，不自动批准上线或对外发布。决定本里「定了要做」要核实适用范围后沿用，不能代替具体执行授权。有效批准按原规则沿用，不因换轮重问；本单已获准且可恢复的本地改名不单独触发确认。这里改的是提示词，不改变工作单批准复用条件、派单守卫、主导不动手或审批卡。

放开原因独立记录：老板已说、没有可用别家、最近派单失败且无替代、`heya task self <原因>`。self 只作用于自己已登记任务，原因必填；未登记任务返回「这一单没开主导不动手，不用声明」，不写事件。「有没有别家可交」问同一个选择器：change 栏有可用的非 self 项就算有；再检查可写/可派、暂停/熔断/出错和锁定准入，不看厂商。失败从 aiw 任务派单账本读取。任务页显示放开原因，shadow summary 计数。回退先关闭开关，旧版本忽略附加表。两端工作单默认折叠一行，点开全文。

实现位置：`src/store/task-orders.ts`、`task-handsoff.ts` 保存附加表；`src/agent/task-orders.ts` 导出说明、绑定审批；`handsoff.ts` 复用影子分类、名录与准入。建任务登记在 `src/store/agent-tasks.ts`，建会话在 `agent-sessions.ts` 写 token 哈希标记，hook 只对带标记的新会话增加检查；旧会话在 daemon 不可达时也保留原行为。锁定任务仅额外允许自己的 order/pick/self，不放开向其他任务转交。失败证据沿用账本 session/actual/seat/ts/kind/rc；只读尾部 256 KiB、最近 24 小时；未核实的模型厂商不猜，无法确认可用替代就放开。详情最多带最近 30 条原因，列表帧只带最近一条；汇总数全量。


 评审修正（2026-11-15）：

- 不认识的命令和 Python/Node 脚本继续放行，每次记录 `unknown`；判断异常记录 `error` 并放行。已知写入（包括 shell/eval 内嵌重定向、下载到文件、tee/truncate/install/dd/cp/mv、npm install）算 edit。删除或改写 handsoff / privacy-mask 标记（含删除父目录）始终拒绝并记录 `protected`，不受总开关、self、老板授权、临时目录豁免影响。开关命令按下节用户批准规则处理。老板每次切换写一条全局事件，重复设置同值不重复记录。
- `.claude/`、`.codex/` 只豁免 memory、projects/*/memory、plans、todos 等笔记目录；设置、hooks、配置不豁免。文件名含 notes、笔记、记录、todo 的 Markdown 也算笔记。
- 有无别家问同一个选择器：任务名单/规则/Agent 页 change 栏里有可用的非 self 项；再检查启停、暂停、只读和锁定准入，不比厂商。候选为空先记 no-other，不能让历史派单失败抢原因。
- `bin/heya-aiw`、`aiw slot -- aiw …` 进入同一派单守卫。heya-aiw 第三个参数实际是内联正文，无法绑定导出文件；开启的新任务应使用明确的 aiw 工作单路径，不能靠这个包装跳过工作单。
- 列表与 SSE 的工作单只带 id/version/doing/risk；单任务接口才带正文、四段字段、运行记录。首条时间线先剥 HANDSOFF_PROMPT，再剥规格和派单尾部。Mac/iOS 折叠行显示编号、风险、要做什么；unknown/error/protected/开关变化均有独立文案。


 第二轮修正（2026-11-15）：
- 版本管理动作不拦；checkout 带路径（包括无 `--` 写法）、`checkout.`、`checkout -f/--force`、`switch -f/--force/--discard-changes` 算改文件。
- `~`、`$HOME`、`$HEYA_HOME` 展开后检查保护路径，删除父目录和 mv 源路径也检查。任务内包装的 `heya handsoff on|off` 仍标 protected；CLI 尽力核验祖先进程身份。
- hook 问不到 daemon 时，只有 handsoff 判断的文件修改放行并尽力写全局 error 日志；protected 仍拒绝，原审批、隐私和锁定门禁不放宽。 评审修正后，开关关闭或任务未参加时 protected 也记录事件；只有 daemon 不可达时写本地日志。

- 子代理改文件与主导同等处理，老板授权、self、无别家等放开条件相同，不依赖 `agent_id` 是否存在。
- pick、运行登记与 handsoff 共用有效派单名录和同一个挑人顺序，包含 aiw 表独有座位。附件由 daemon 导出到工作目录 `.heya-order-*.md`（工作单豁免）；只接受不超过 200,000 字节的 UTF-8 普通文本文件（无 NUL），同名已有文件须内容一致，不覆盖符号链接或不同内容。
- `--result` 只找最近一次非评审运行；`--result N pass|fail [哪条没过] --review` 只记最近一次评审，互不覆盖。

 开关授权修正（2026-11-16）：
- 主聊天和任务会话共用规则，且不依赖 handsoff 是否打开或任务是否参加。只认可单独的 `heya handsoff on|off`、`heya privacy-mask on|off`（可用 heya 程序路径）；包装命令及混合调用仍拒绝。路径保护只检查已识别操作的实际目标：写入、删除、移动或建链接命中 `agent/handsoff-on`、`agent/privacy-mask-on`、`agent/handsoff-sessions/**` 时拒绝并记 protected；删除、移动、改名其祖先目录也拒绝。识别 `~`、`$HOME`、`$HEYA_HOME`、花括号、相对路径及通配符。Write/Edit 只查目标路径，补丁只查文件头目标；正文中提到标记不拦。读、列目录、普通 heya 命令和 HEYA_HOME 下其他文件读写不因路径保护被拒绝，原守卫与 handsoff 动作规则保留。不读取脚本文件，未知脚本按原 unknown 口径放行并记事件，不是任意程序运行时的文件系统隔离（2026-11-16 收窄误拦）。离线拒绝记本地 handsoff.log。
- 主聊天按 requestProvenance 识别真实入站的用户原话；任务按 origin/originalText 识别。只看当前请求中最新一句，已经结束的轮次不兜底复用；排队中的新消息也参与许可绑定，后一句「不要／先别／算了」及同条消息里的否定撤销前面的授权。
- 用户原话要点名对应开关和目标方向；「继续／可以／嗯／行／ok／按建议做」只有在本会话上一条助手回报明确提议改这个开关、方向相符时才算授权，不能借另一开关、另一任务或旧建议。否则先等现有审批卡批准，标题分别显示「改变主导不动手」「改变隐私遮罩」。老板点「交给 Heya」时复用 `task_handoffs`：仅当前在途轮次原样命令一次，不再弹卡，转交正文不能冒充新的口头授权。
- daemon 批准后发内存一次性许可，绑定会话、开关、目标值和轮次，120 秒到期，重启失效。CLI 带会话 token 经 `switch` hook 操作消费许可，由 daemon 改标记并记录「用户批准」及批准来源；换目标、换轮次或重放均拒绝。没 token 但祖先属于活动 AI 会话仍拒绝，`env -u HEYA_AGENT_TOKEN` 不能绕过；终端直接运行保留原用法。
- 守卫不可达时开关命令拒绝。实际变化才记全局 switch-on/off 事件并刷新设置版本，隐私遮罩事件不计入 handsoff 任务计数；审批取消、拒绝、到期或轮次中断不发许可。


## 任务自主补话（2026-11-17，）

任务自主补话：任务会话不用用户这一轮发话也可单独执行 `heya task send`，写清来由、要对方做什么和验收；拒绝自己给自己、本任务或目标锁定、目标已关闭。无用户发话时标头用「（任务 #N 自己发来的，不是<callName>的话）」，主任务回子任务仍用「（你的主任务 #N 回复你）」。每个发送任务滚动一小时最多成功补话 6 条，第 7 条返回 `too-many-sends`；`agent/task-send.ts` 共用处理，`task_self_sends` 小表持久计数，失败不占次数，重启不清零。跨机在发起端账本统一计数，空 cause 可补话；非空 cause 仍核验老板来源，重发按 idem 不重复发送和计数。`task start`、`schedule add` 仍要用户这一轮发话，主会话 send 不变。目标已关时在本任务用「要你定：」建议另开，限额已满时停下并在回报里问用户。

（结构化声明， 更新）：报 ask/do 必须带 `--item "<事项>"`，CLI 缺事项即报错。只写用户本人能处理且阻塞后续的事。建议另开用「要你定：」请用户拍板。可选复查和普通建议写进回报正文，做完就报 done。后端优先采用独立 item，普通 note 只说明本轮去向。旧记录缺 item 时，从本轮回报提取相应的第一段有效事项（ask 取「要你定／问你」，do 优先取「要你做」，其次取未按的「交给 Heya」按钮事项）。正文推断使用同样的取词规则，未按的「交给 Heya」按钮单独提供点击事项。提取的事项去掉前缀、合并换行，最多 120 个 Unicode 码点，超长以「…」结尾。没有回报时保留有效的 ask/do。有回报但仍缺事项的旧 ask/do，有未完成定时或非服务后台活时归 external，否则归 done。时间线保留原有降级标注，无去向追问不因此触发。审批卡独立判定。列表和详情用 `activity.why` 显示事项，子任务保留编号。同一轮继续使用现有 destination 的 item 字段，跨机沿用原协议。

### 任务说明顺序与规则主题

身份行后立即放任务原话，随后放规格和派单名单；「—— 做事规矩 ——」引出开场红线。App 兼容在原话前放旧规则的任务。任务转到另一台电脑时，在执行端核验提示里的名单；任务授权仍以原有派单与审批守卫为准。

| 原规则 | 位置 |
| --- | --- |
| 授权、文件暂存、隐私、只读、核实、范围、报档、报去向、界面语言、Heya 叫法与回报命令例外 | 开场红线 |
| 四种去向的详细条件与回报格式、图片、附件、成果和私人文风 | `report`、`owner-report`、`locked-report` |
| 审批卡、批准范围与复用、可恢复的本地改名 | `authorize` |
| 查记已定事项、登记及标记纠正 | `decision` |
| 不停在可自行解决的卡点、试验与重试、进展、档位细则、拆小编辑、点名座位、记忆读法 | `work`、`locked-work` |
| 工作单、选座、接手、验收记录 | 主导附则和 `dispatch` |
| 仓库对齐、起标题、私人补充、习惯、技能与反馈入口 | 开场红线之后 |

## 等待原因 waitReason（ 契约）

本节是通过两轮评审的第二段合同。下文的代码位置是评审时核对的入口。

### 字段和优先级

daemon 给 `GET /api/tasks` 和 SSE `tasks` 快照的每个任务项算同一个可选对象 `waitReason`。没有有效原因就省略字段。每行最多一个原因。Heya 用它写原因，分栏仍用 `column`，原样保留 `columnReason`。两条输出路径见 `src/channels/app/index.ts:534,704–724` 和 `src/channels/app/task-routes.ts:170–183`。

先筛掉已失效、归属不符和当前设备看不到的事实，再按下表从上到下取第一个。审批、回答都是明确可做的事。登录排在审批前，因为不登录就无法继续当前会话，也可能无法处理会话里的弹窗。单纯的出错、卡住和等外部排在明确的操作之后。

| 顺序 | 字段形状 | Heya 中文 | 事实入口 |
| --- | --- | --- | --- |
| 1 | `{"kind":"auth","machineName":"B"}` | 要去 B 登录 | 本轮 OSC auth、仍卡在登录屏、或本轮仍有效且没有 stop 恢复卡在场的订阅账号登录故障。见下文。 |
| 2 | `{"kind":"approval"}` | 要批 | 有效审批卡、计划确认卡或本轮 OSC permission。 |
| 3 | `{"kind":"question"}` | 要回答 | 有效提问卡、本轮 OSC question 或有效回报 ask。订阅账号登录故障的 stop 恢复卡按下文优先处理。 |
| 4 | `{"kind":"do"}` | 要你做 | 有效回报 do。 |
| 5 | `{"kind":"error"}` | 出错 | 尚未被新一轮接手的失败回报，或本轮仍有效的结构化故障。 |
| 6 | `{"kind":"stuck"}` | 卡住 | 不明的启动阻塞、久无动作、长后台活未答、送达超时或追问后仍说不清。 |
| 7 | `{"kind":"external"}` | 等外部 | 有效回报 external，或任务确实在等自己的未完成定时。 |

同一来源任务的订阅账号登录故障有有效的 stop 恢复卡在场时，直接取该卡的 `question`，即使也采到了登录阻塞。卡片可提供「换模型」等无需登录的出路。其余情况按表取主原因，`auth` 只来自有效登录屏、OSC auth，或恢复卡已不在但故障仍有效的订阅账号登录故障。

`machineName` 必填，放执行机显示名，用于写「要去 B 登录」。跨机取该执行机的 `taskWhere().name`，本机取自己的电脑显示名，缺可用名称时用「本机」。机器 ID 和纪元留在 daemon 作归属校验。子任务触发的登录用子任务的执行机。见 `src/computers/where.ts:18–22`、`src/computers/index.ts:157,308`。

### 事实来源、轮次和失效

- **本机会话。** `hc` 从 `terminal.get` 取 record。仓库样例的阻塞形状是 `record.status = {state:"blocked",kind:"auth"}`，适配器只读 `record.status.state`，把 error 折成 done。第二段在 `HerdrAgent` 及启动 blocked 返回值加可选 `blockedKind` 和 `turn`，仅在 blocked 时白名单读取 `record.status.kind`。随现有任务会话采样写入 daemon 内存，按 `task:<id>` 找当前 `agent_sessions`，保存会话行 ID、`startGen` 和采样所在轮。取样前后都核对归属。同一会话有并发查询时，只应用较新采样；异步查询返回后发现轮次已换就丢弃。下一次明确的非 blocked 状态、会话消失、打断、轮次结束或换会话时清掉。RPC 失败和 unknown 不制造新的原因。线上 hc 0.1.14 的 schema 已核实：`Terminal.status.kind` 只在 blocked 有意义，`Terminal.turn` 在状态每次离开 working 时加一。见 `test/agent-hc.test.ts:79–84`、`src/agent/hc.ts:195–205,296–299,461–464`、`src/agent/herdr.ts:3–5`、`src/agent/router.ts:963–982`、`src/store/agent-sessions.ts:59–60,126–127`。
- **轮次标识。** 本机已有请求以 `sessionRow + startGen + batchId` 记在途批，提交后用 `promptId` 进一步确认归属。优先使用 hc 的 `Terminal.turn`，只在同一会话行和 `startGen` 内比较。缺少原生轮号时，按 `(sessionRow, startGen)` 在 daemon 内存中维护，和当前轮及采样一起保存，计数器不落库。`startGen` 标识会话启动代次，`batchId` 标识在途批，`promptId` 用来确认提交归属，轮号只用于标识和排序该代次内的轮次。有批号时把当前轮与批次及已确认的 prompt 关联，启动未交付或自发轮没有批号时也能用轮号标识。进入启动等待先分配一轮，从启动等待转入首批提交时推进。此后每确认一次新一轮提交（包括自发轮）推进一次，同一提交的重复确认不推进。轮次结束、打断、停止或关闭时清空当前轮和采样，同代次保留计数器。重开时清除旧轮，进入新一轮时再分配。换代次或换会话重新计数。daemon 重启清空内存，从当前会话重新确认轮次和采样。定时排队和同一轮的 hook 插话不推进轮号。OSC 样本缺足够归属时只认当前已核对的会话和轮，无法确认的阻塞降为通用 stuck（须有新鲜阻塞事实）。定时、新消息的交付与 hook 收批入口见 `src/store/agent-deliveries.ts:39,64,142–167`、`src/store/agent-requests.ts:317–355`。
- **卡片。** 从 `appPending(now)` 取仍有效的卡条目，再按 `!answered` 过滤出未作答条目。审批在 `approvals`，通过调用归属找任务。提问和计划确认在 `agent_questions`，按 `logical` 找任务，按 `(id,index)` 区分子卡。新卡生成时绑定当前轮和执行归属。旧卡无轮次字段时，本机审批用现有调用关联的会话，跨机镜像卡核对当前执行机与镜像归属，提问用原 logical 和既有有效条件兼容。已知卡早于当前轮时排除。新一轮开始、停止、关闭和换机后，旧轮卡不参与新标签；存量卡片的现有生命周期照旧。作答事务提交后、过期时重算。同轮卡在场时由卡片作答状态负责同类原因；最后一张关闭后，同一个阻塞样本不能把这一类原因带回来。新的阻塞须在恢复或新调用后重新确认。只有队列 hold、缺具体卡或 OSC kind 时可落为 stuck。见 `src/store/app.ts:217–247`、`src/store/approvals.ts:163,235–278,329–360,434–448`、`src/channels/app/task-columns.ts:165–169`。
- **回报。** `heya task end` 仍只收 done、ask、do、external。沿用 `effectiveDestination`。done 不产生原因，ask → question，do → do，external 要有本任务未完成的定时、非 service 后台活或本任务及后代的当前待批卡。去向绑定 `agent_task_destinations.round`（任务请求的 rowid）和 `requestId`。有更新且未撤回的请求便失效。新一轮、停止、关闭或换机后，旧回报不能当作当前原因。跨机回报沿现有 `done` 引用取发起端的 round。没有引用时沿用现有的初次转发或最后已答轮规则，不能借用更新的在途轮。见 `src/agent/hook-server.ts:325`、`src/agent/tasks.ts:52–71`、`src/store/task-destinations.ts:74–110`、`src/agent/task-destinations.ts:45–54`、`src/computers/handoff-delivery.ts:18–49`。
- **旧回报。** 没有 destination 时由正文识别。按顺序判断「要你定／问你」→ question，「要你做」或尚未按下的「交给 Heya」→ do，有本任务未完成定时 → external，「收工」→ 无。显式 done/external 带明确问句或要做事项时按既有 `effectiveDestination` 取正文的 ask/do。显式 ask/do 缺有效事项且正文也没依据时按原规则降为 external/done。认不出来时沿用切换日前的旧规则和切换日后的追问规则，只有归到 halfway 才显示 stuck。正文和旧错误回报只在所属轮仍有效时采用。见 `src/agent/task-destinations.ts:13–54`、`src/channels/app/task-columns.ts:87–100,237–262`。
- **登录屏。** Codex 启动读屏可识别登录，写回报 `event:"blocked",screen:"login"`，跨机目前经 report 信封落在发起端。第二段在识别屏幕时记录当前启动代次的阻塞；会话就绪、屏幕离开、会话终止或新代次开始即清。执行端用下一节的 state 同步这个实时原因。旧通知仍显示在时间线；旧执行端只发通知而无法确认它仍对应当前轮时，列表沿用原来的「卡住」。见 `src/agent/session.ts:743–760`、`src/computers/handoff.ts:237–244,257–286`。
- **Claude 登录故障和 error。** `StopFailure` 读错误类型与最后消息。`claudeFault` 认 `authentication_failed` 和登录失效等明确文本，任务路径走 `claudeCodeFault`。只有故障落到当前任务、未自动接续或切换，并且 `readStop(task)` 的 `fault.kind="auth", fault.source="claude"` 仍有效时，才纳入本轮订阅账号登录故障。API key、relay 鉴权失败显示 error，由结构化故障区分；全局 Claude 登录告警不能套到其他任务。登录恢复、换账号／座位已获准接续、收到新话、任务结束或换机时，旧故障退出候选。有效的 stop 恢复卡在场时直接显示该卡的 `question`。已选「Claude 登录好后自动继续」或卡已关闭等情况下，若恢复卡已不在且订阅账号登录故障仍有效，才显示 `auth`。普通 error 来自本轮失败回报的 `provenance.event="error"`，例如启动退出或执行失败；要求现在未执行且没有更新请求接手。不能拿 hc 折成 done 的状态反推错误。见 `src/agent/claude-auth.ts:17–24`、`src/agent/provider-fault.ts:36–52`、`src/agent/ingest.ts:304–361`、`src/agent/task-stop.ts:33–66,168–211`、`src/agent/router.ts:859–864`、`src/channels/app/task-columns.ts:68`。
- **stuck。** 沿用 blocked 通知还新鲜且没有后续步骤、执行中或后台活 30 分钟没有动静、送达超时和 halfway。按当前阻塞、后台项或请求计算，继续推进、完成、后续回报或请求取代旧事实后重算。后台活的自动核查仍保留，每段只发一次。见 `src/channels/app/task-columns.ts:24–30,69–100,115–148`。external 绑定当前有效去向和仍存在的定时或后台项，项完成、取消或换轮后重算。已经按原规则提升的父任务，用下文的子任务归属。

### 多张卡和子任务

先按 `(target,id,index)` 去掉重复条目。不同卡的同类原因合成一个候选，再按优先级取主原因。同类来源若需决定归属（例如两台机器同时要登录），本任务优先，其次取任务编号较小的后代。同一任务内的同类卡按创建时间、事件 ID 升序。两张卡同时作答分别走原事务，每次投影从已提交数据重算。批量写在同一事务时只见提交后的结果。若分别提交，可以先看到仍未作答的卡；两张都答完时只剩其他有效原因，或者省略字段。见 `src/store/app.ts:237–247`、`src/store/approvals.ts:275–278,350–360`、`src/channels/app/index.ts:704–724`。

现有 `shownParent` 决定任务行归属，继续沿用已有的后代升级规则。父任务结束只清自己的原因，仍开着的后代可以给父任务行提供原因。投影先核对真实来源任务的会话、执行机和轮次，再合并到可见行。向上级提问、且上级能答时，不因此向老板升级。见 `src/channels/app/task-routes.ts:105–139,170–183`、`src/channels/app/task-family-view.ts:16,62,198–209`。

### 跨机顺序和时效

- 执行端在现有完整 `state` 快照内附当前原因及执行端轮次标识；清除时在内部快照里显式发送空值。发起端的 App 输出仍省略空字段。现有快照发送端递增 `stateSeq`，替换还未发的旧快照。发起端在去重事务内先核对任务当前执行机和 `epoch`，再只接收 `seq > stateSeq` 的快照，连同原因一起写入现有 `computer_task_steps` 投影。执行端轮次只在同一纪元、同一会话代次内比较。fallback 轮号只用于本端，任何时候都不跨机比较，跨重启仍用 `stateSeq` 判定快照先后，用既有转发引用核对请求归属。发起端已经确认更新轮时，不接受较早轮的原因；已有转发引用时，用现有 `computer_heard` 的关联确认轮次。发起端以本地镜像卡的状态作为卡片候选的依据，快照中的 OSC 只补会话弹窗。镜像作答或过期后，同轮同类旧快照不能复活原因。换机时移除旧原因，新纪元重新计序。即使从 A 换到 B 后又换回 A，A 的旧纪元仍丢弃。迟到的回报只能按回报路径进历史，不能覆盖已有的实时登录原因或复活已清掉的原因。见 `src/computers/handoff.ts:237–244,272–286,611,689–707,750–753`、`src/computers/handoff-delivery.ts:57–63`、`src/computers/move.ts:138–143`。
- 复用跨机任务的完整快照。电脑模块每 5 秒调用 `handoff.tick()`（`src/computers/index.ts:259`），已有的 `kick()` 也会触发同一路径，例如转发回报或收到 stop／close／reopen／interrupt（`src/computers/handoff.ts:619–625,645–671,757–768`）。tick 合并并发调用，先扫描托管任务再冲刷发件箱。快照变动才发，重启、收到发起端消息或动作、转发回报时把已发快照置空，下次扫描必发；只有后台项 `activeAt` 变化才受每分钟一次的节流。把 `waitReason` 和清除值加入同一快照的比较和发送。发起端按 `stateSeq` 接收，由 `applyStateSnapshot` 调 `saveTaskStep` 落投影。见 `src/computers/handoff.ts:140,279–286,556–560,689–707`、`src/computers/handoff-liveness.ts:1–13`、`src/computers/handoff-delivery.ts:57–63`、`src/computers/task-progress.ts:53–59`。
- 本机原因沿用 SSE `tasks` 推送。现有 push 默认每 500 毫秒运行，进度事件也会触发 push。有连接时按库变更和待办变化重算，内存状态还有 2 秒缓存时限；任务帧序列化内容变了才发。已采到的原因和清除都进入该投影，远端快照落库也走同一路径。见 `src/channels/app/index.ts:188–191,305–308,586–588,605–619,704–724`。
- OSC kind 随已有读数收下：`Hc.ready` 的启动采样、`AgentSessionManager.ensure` 检查已有终端、路由看守检查已送达批次及打断、自发轮或仍有后台活的任务弹窗看守、启动超时和补按 Enter 时已有的 `getAgent`。启动读屏沿用 `startLook` 的登录识别。见 `src/agent/hc.ts:290–300,461–464`、`src/agent/session.ts:382,743–760`、`src/agent/router.ts:807,934–982,1035–1043`、`src/agent/task-popups.ts:44–63`、`src/agent/stuck-restart.ts:62–67`、`src/agent/send-batch.ts:231–249`。本段不新增 `terminal.get` 轮询。
- 网络正常、两台 daemon 均实现本契约且 Heya 的流可写时，已采到的原因从采样到显示以 10 秒内为目标，端到端实测**待核实**。从终端实际出现登录阻塞起算还有采样缺口：轮中只有 OSC 且没有 hook 或卡片时，`sent` 检查同批次至少隔 30 秒才再读，自发轮或仍有后台活的任务弹窗看守也至少隔 30 秒才再读。刚查完才出现的阻塞仅等采样就可能超过 10 秒。启动时如果只有登录画面、没有 OSC 状态，`Hc.ready` 的无状态等待最长 15 秒，之后才走启动读屏，也可能超过 10 秒。这两处是本版接受的已知采样缺口，沿用现有采样时机，不补查询。见 `src/agent/router.ts:963–969`、`src/agent/task-popups.ts:18,44–57`、`src/agent/hc.ts:96,290–300`、`src/agent/session.ts:743–750`。
- 用来源执行机现有的 quiet 判定显示「状态可能过时」。读数已清且距最近 `max(lastOk,lastHeard)` 超过 60 秒才成立。保留最后一个仍属当前执行机和纪元的原因供阅读，给该原因带可选 `stale:true`。本机不带 stale，远端正常时也省略。刚断网到 quiet 之间仍显示最后所知；单次拉取失败不等于失联。重连后在既有连接恢复或状态拉取恢复路径触发当前快照补发。执行端沿同一 state 路径重发一次完整快照（原因没变化也发），发起端收到当前纪元的新快照后去掉 stale 或清掉旧原因。其他已验签的入站请求可解除电脑 quiet，但不能替代这次原因刷新。先前 quiet 的标记保留到刷新。旧执行端没有该快照字段时保留原列状态。见 `src/computers/where.ts:8–22`、`src/computers/directory.ts:195–196,431–438`、`src/computers/handoff.ts:689–707`。本段沿用已有连接和传送，不加心跳。

### 18 种 columnReason 的映射

下表说明该旧分类本身能提供的候选。每行仍按实际证据和前述优先级选择。旧分类失效时，它产生的候选也失效。现有定义和判定见 `src/channels/app/task-columns.ts:19–21,63–100`，子任务归栏见 `src/channels/app/task-routes.ts:170–183`。

| columnReason | waitReason 候选 |
| --- | --- |
| closed | 自身不在等。仍开着的后代按上面的归属规则。 |
| card | 有效审批或计划确认 → approval；有效提问 → question；仅有 hold → stuck。 |
| error | error。当前订阅账号登录故障有 stop 恢复卡在场时取该卡的 question，卡已不在且故障仍有效时取 auth。 |
| stuck | stuck；当前有登录屏或 OSC auth 则 auth，有明确 permission/question 则按该类。 |
| quiet-stuck | stuck |
| long-command | stuck |
| decide | question |
| do | do |
| reopened | 不在等；保留原「重新打开」提示。 |
| running | 本项不在等；另核对实时 OSC 或卡。 |
| background | 单纯后台运行不在等；有效 external 去向 → external。 |
| dir | 不在等这七类原因；保留「等目录」。 |
| child | 归栏表示有后代在做；本项不产出候选。后代升级另算。 |
| scheduled | external。Mac 和 iPhone 有 `waitingFor` 时优先显示定时行（何时再看 · 看什么）。 |
| done | 不在等。 |
| halfway | stuck |
| asking | 不在等这七类原因；保留 Heya 正在追问的提示。 |
| undelivered | 不在等这七类原因；未送达超时由  的 you/undelivered 表示；对端已收存但迟迟无回音并超过失联期限时，沿用 stuck。 |

### 计数和兼容

- `pending.count` 继续按未作答卡条目计，一条审批数一张，一道多题提问每个未答 index 数一张。两张同任务卡仍计二。见 `src/store/app.ts:217–247`、`src/channels/app/index.ts:704–709,731–739`。
- 任务列表「需要你」栏的红点现按可见任务 ID 计，同任务多张卡也只计一，沿用这个口径。未读回报独立，`unseen` 和已读接口照旧。Mac 菜单栏数字现用 `needsAsking = len(askOrder)`，未作答卡逐卡计，两张同任务卡计二，等待会话和未被卡覆盖的待处理任务沿原规则计，`askOrder` 和 `needsAsking` 照旧。iOS 首页沿用 `Need.id` 合并，核对后代归属。`waitReason` 不改变 `column` 或 `columnReason`，「需要你」栏及其红点仍由 `column` 决定。登录屏或 OSC auth 产生的有效 `blocked` 通知沿用 `stuck → you`，订阅故障的有效 stop 恢复卡沿用 `card → you`，无需新增分栏机制。仅在内存采到 OSC kind（auth、permission、question 一视同仁）、既没有有效 `blocked` 通知也没有卡时，只显示原因，不因此进入「需要你」，也不为此补写 `blocked` 通知（正常路径同一信号已写过通知；这类边缘情形同样不会重报。已确认的 Claude 权限框挡住排队消息时适用下文的送达规则。复审结论见  评审第二轮）。恢复卡退出后显示的 `auth` 也沿用现有分栏。`external` 和 `stale` 都不产生 `you` 列。分栏入口见 `src/channels/app/task-columns.ts:63–70`、`src/channels/app/task-family-view.ts:104–108`。通知路径见 `src/agent/session.ts:701–735,748–760,785–795`、`src/agent/router.ts:970–983`、`src/agent/task-popups.ts:57–64`，恢复卡见 `src/agent/task-stop.ts:200–206`。见 `apps/desktop/ui_needs.go:25–38,91–109,128–129,229–233`、`apps/ios/Core/Chat/HomeLogic.swift:365,395–415`、`apps/ios/App/Views/HomeView.swift:24`、`docs/app-api.md:862–867`。
- Mac 的 GET 和 SSE 用 Go JSON 解到 `Task`，未知字段忽略，原 `ColumnReason` 是 string。iOS 的 GET 和 SSE 解到 `TaskList`，`TaskSummary` 只按 CodingKeys 读，`columnReason` 走宽容的字符串读取。旧端跳过整个新对象，里面有未知枚举值也不会让任务解码失败。见 `apps/desktop/internal/heyaapi/client.go:343,605–613`、`apps/desktop/internal/appstate/stream.go:270–275`、`apps/desktop/internal/heyaapi/models.go:215`、`apps/ios/Core/API/APIClient.swift:231`、`apps/ios/Core/API/Phase2Models.swift:351–359,441`、`apps/ios/Core/Chat/ChatModel.swift:420–422`。
- 新客户端用可选对象和字符串读 kind。未知 kind、缺字段、null、坏形状或 auth 缺机器名，都回退到已有 `columnReason`、`waitingFor` 和旧 `displayState` 的显示路径；未知键照常忽略。旧 daemon 因此显示原来的「等你／卡住」等提示。字段是向后兼容的增加，`apiMajor` 仍为 1，无需协议次版本；iOS 的大版本检查由路 4 处理。见 `src/channels/app/api-version.ts:2`、`docs/spec/app.md:106`。

### 与  的关系

`waitReason` 是当前在等什么的唯一原因投影。列表、SSE 和详情使用同一套来源和优先级， 从选中的原因及其所属任务生成 `activity.why` 和 `who`。原分栏继续取 `column`、`columnReason`。 保留待批张数、卡住时长、暂停和没说清去向等细分以及针对来源任务的操作。没说清去向（`you/halfway`）时只提供「关掉」。原因缺失时保留旧提示。

Mac 和 iPhone 的「需要你」任务行只显示  的 `activity.why`，同一句带登录电脑和状态可能过时提示。其余栏显示 `waitReason` 文案，「在等别的」有 `waitingFor` 时优先显示原有定时行。详情顶部的原因、对象和操作由  的 `activity` 呈现。

消息未送达沿用  的分栏优先级。列表和详情先看首个需要你的后代，再看任务自身；若选中的分栏原因为 `you/undelivered`，`activity` 用送达时长、目标电脑和该消息的操作。可重发、撤回可撤的那条消息或确认关闭任务，无法撤回时显示相应提示。仍在送达时限内的子任务留在「在等别的」。送达状态独立于 `waitReason` 七类原因，同一来源任务若有过时提示仍并入该行；同一来源任务若同时要去某台电脑登录，`why` 先写「要去 X 登录」（不登录，重发也进不去），送达时长、重发、撤回、关掉照留（父 定）。 同一任务已确认停在会话原生权限框（OSC permission）时，排队的消息不遮盖批准原因。Heya 在「需要你」引导用户打开任务终端，确认同意后选 Yes。确认框清除后按原送达状态重算。跨机以执行端确认消息实际进入会话为准，转发或接收回执只说明消息在路上。

权限框只覆盖同一任务的送达提示。跨机快照过时或对端沉寂时，仍按原送达状态展示。本机的步骤或钩子活动晚于采样时，旧权限框失效，未知状态的采样不刷新它。数据库分栏可读当前跨机快照。本机内存中的观察不随数据库持久化。执行端撤回的请求仍结清投递记录，但不作为进入新一轮的证据。

本机终端自己发起的轮次没有在途批次时，若排队消息因旧会话忙碌而等待换会话，路由器对已观测到的 permission 约每 30 秒重新采样。确认框仍在则继续显示，采到离开确认框后按原分栏规则重新判断。任务列表和详情每次请求对每个任务只计算一次等待原因，读取失败时记录异常并按原分栏事实生成列表和详情。

### 不做

不改推送分级。审批、提问和计划确认不推 Bark（、，`docs/design/app.md:41`）。不加心跳或新事件协议，不改 destination 四个取值、`heya task end` 或 `heya task status`。

### 第二段实现清单

1. 评审通过再开工。改 `src/agent/hc.ts`、`src/agent/herdr.ts`、`src/agent/router.ts`、`src/agent/session.ts`，接 OSC、当前会话与启动屏。接入 `src/agent/task-stop.ts` 的当前故障，给卡片创建和回报路径保留归属（`src/store/approvals.ts`、`src/store/agent-tasks.ts`）。现有去向入口可复用。
2. 改 `src/computers/handoff.ts`、`handoff-delivery.ts`、`task-progress.ts`、`move.ts` 和 `directory.ts` 的连接恢复入口；沿 state 持久投影、失联与重连清除。改 `src/channels/app/task-routes.ts`、`task-family-view.ts` 和同目录的共享状态计算；GET 和 SSE 用同一投影。给 cache 失效补上连接和内存原因变化测试。
3. Mac 改 `apps/desktop/internal/heyaapi/models.go`、`apps/desktop/ui_needs.go`、`apps/desktop/ui_task_columns.go` 和 `apps/desktop/ui_tasks.go`。iOS 改 `apps/ios/Core/API/Phase2Models.swift`、`apps/ios/Core/Chat/HomeLogic.swift` 与 `apps/ios/App/Views/HomeView.swift`；等路 4 合入或先对齐文件。Mac 的 `askOrder` 和 `needsAsking` 沿用现状。按 Heya 功能地图和现有词条维护入口。
4. 补 `test/agent-hc.test.ts`、`test/app-task-columns.test.ts`、`test/task-destinations.test.ts`、`test/computers-handoff.test.ts` 及 App 快照用例。覆盖七类、无等待省略、所有 18 条映射、旧报告、各优先级、错误账号类型、开始／打断／结束清理、后代归属、两卡并发答及仅答一张、过期和同帧计数。跨机测乱序及重复 seq、A → B 后 A 的迟到 blocked、换回 A 的旧 epoch、回报先后乱序、登录恢复、内存有 OSC kind 而 `blocked` 通知已陈旧且无卡时原因照常显示而 `column` 不变、正常条件下已采到的原因从采样到显示 10 秒内的目标及两处已知采样缺口、断网 quiet、重连同原因重发和重连时原因已消失。
5. Mac 和 iOS 的解码回归用 GET 与 SSE 同形快照，覆盖旧解码器遇新字段、新解码器遇旧 daemon、未知 kind、坏字段和任务红点去重。Mac 和 iOS 各留五张场景截图（要批、要回答、要你做、去 B 登录、出错）。按原单由另一家评审，合主线与上线前交父任务确认。

### 范围外发现

Android 也读 `columnReason`，本单范围外，旧解码会忽略新字段（`apps/android/engine/src/main/kotlin/ai/heya/android/engine/BusinessCodec.kt:7–35`）。
