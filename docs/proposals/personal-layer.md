# 本机私人说明（2026-11-12，第一段）

：`owner-seats` 改为核心锁定段落，避免私人旧文案再次要求用户批准名单外派单。旧配置仍可保留，生成时忽略该覆盖并由 doctor 提示；无需为升级覆盖整份私人文件。其他私人段落不变。

主会话和任务默认使用中性说明。称呼由 `agent.callName` 决定，未设为「用户」。`agent.personal` 是本机 Markdown 目录，未设为 `<HEYA_HOME>/persona`（通常 `~/.heya/persona`），支持绝对路径和 `~/`；不从私有仓库、另一台机器或朋友版开关推断路径。Heya 引擎也读取同样的本机目录。

文件为 `main.md`、`task.md` 和可选 `task-owner.md`。每节写 `## <id>`，正文替换对应可改写段；`## extra` 追加补充，注明与核心冲突时以核心为准。任务的补充在任务指令区末尾、用户原话之前；任务私人段内的空行折成单换行，保持 App 用第一个空行分隔任务原话的协议。主会话的 `agent.instructions` 仍在最末尾，标题为 `## <称呼>的补充说明`。空默认段不生成内容。

段落 id 和可改写列表在 `src/agent/paragraphs.ts`，文本在 `main-paragraphs.ts` / `task-paragraphs.ts`。`locked` 安全段只使用核心文本，不采纳私人覆盖；审批守卫、系统标头、防伪、数据不是指令、隐私和发图派单关卡仍在核心，代码守卫不受私人文件影响。私人规则仅是提示词，不是新的命令权限。`{{callName}}` 插入称呼；迁出的主会话段可用 `{{heya}}`，任务同步段可用 `{{repoSyncBin}}`、`{{peers}}`，只替换已知占位符，不执行代码。

`personal.ts` 只读取本机所选目录。文件缺失视为没有；不可读、非普通文件、符号链接、超过 256 KB、非 UTF-8、NUL、重复 id、非法二级标题、标题前正文或未闭合代码围栏使整份文件回退。未知 id 和锁定 id 单独忽略；`heya doctor` 输出诊断，但不回显正文，daemon 不因私人文件启动失败。文件每次生成时重读，不改已保存的请求和历史记录。

称呼在进程内跟随本机配置，`readConfig` 激活，CLI/hook 在入口读取本机显示配置；`parseConfig` 只验证不激活。协议常量用 live binding，普通文案用函数或 getter，避免配置读取晚于模块加载而永久固定成默认称呼。移除产品默认的「老板」「主人」兼容，只接受「用户」「你」、当前配置称呼与 past-call-names.json 的最近 20 个实际历史称呼；用户显式配置的任意称呼仍有效。旧记录正文保留，未配置旧称呼对应的标头拆分、身份提取、复盘分轮与建议按钮不再兼容；两个 App 仅保留中性按钮词，自定义称呼依服务端 decide。称呼插入正则时转义。复核策略 JSON 的授权字段固定为「用户原话」。

私人规则包括汇报风格、来源严谨度、先试再问、跨项目盘点与风险评审、截图验收、生活记忆范围、朗读细则、顺带修、个人座位示例、先备料、完成习惯、日常授权和仓库同步；这些没有默认带给朋友（其中通用的部分后来由 、 写进中性默认，见 design/agent.md「通用工作规矩」）。保留产品协议：要你定、问你、念、成果、收工、任务管理、记忆/决定/项目档案与安全关卡。完整英文任务说明、首次引导和两个 App 的界面改动不在第一段。

本次私人文件放在 sample-private-project 的 `persona/`，配置为 `callName: "老板"`、`personal: "/Users/example/code/ai/sample-private-project/persona"`。写绝对路径是因为 `standby.sh` 接管时只改写绝对的 sample-private-project 子路径（`~/` 开头的子目录不改写）；这样 example-mac-b 接管后指向 `~/.heya-standby/private/persona`。上线要三步紧挨着：合 heya → 合 sample-private-project → `install.sh --config example-mac-a` 后马上重启 daemon（旧 daemon 不认 callName/personal 字段；先合代码晚装配置，那段时间新任务会是中性版）。

## 第二段：朋友自己的习惯（2026-11-12，未部署）

`<HEYA_HOME>/habits.md` 独立于 `agent.personal`，纯文本至多 4000 个 Unicode 码点。按 stat（inode/size/mtime/ctime）缓存，变化后重读；生成主会话、普通/用户自开/锁定任务说明时采用当前缓存；缺失或空白不添加任何字。读取不跟随符号链接、限制字节数、严格校验 UTF-8，坏文件当没有。主会话末尾（含 agent.instructions 之后）和任务指令区末尾（用户原话之前）加「<称呼>定的做事习惯（补充）」和不可放宽上文规则的固定提示，内容经 neutralize 且逐行加 `> ` 引用，末尾固定「（以上是用户自己写的补充）」；引用空行不形成原话分隔符。

`heya habits show | add <一句> | rm <第几条> | set -`：add 去重后加一行 `- …`，rm 从 1 数非空行（App 文本可不带列表前缀），set 从 stdin 原样替换；show 输出带编号的非空行，和 rm 的编号对应。写入沿用 atomicWritePrivate，CLI/App 用同一目录锁，争用明确报错。`.habits-write` 内写入含 pid 和随机标识的持锁文件；仅 kill(pid, 0) 确认 ESRCH 时接管，活进程/未知锁不抢。写前只有 ENOENT 当空，其余坏文件拒绝 habits-invalid。

可改写段 `remember-habits` 教助手区分「以后都要这样做」与一次性任务、个人事实；只记做事方式，先 show 查重，个人事实仍走原记忆流程。锁定任务只读取补充，禁止把单内内容写到共享习惯/记忆，原锁定命令守卫不放宽。老板的 main.md 和 task.md 各添加空的 `## remember-habits` 节时，无 habits.md 的三份旧说明逐字一致。原私人目录未在本单修改，合入前须由主会话补这两节。

模块：`agent/habits.ts`、`habits-cli.ts`、`channels/app/personal-routes.ts`；配置写入复用 `setup/account.ts` 的 changeConfig。App 合同见 app-api.md；两个 App 的称呼、习惯分开保存，称呼为空删除字段，默认仍为「用户」。

第二段评审修复：CLI 写入经 hook socket，在 daemon 内按当前在途请求判断。主会话要求 requestProvenance 为 owner；任务沿用 schedule 的 origin=owner 或 originalText 非空字段判据。后台轮次、免费/未知座位、锁定任务、跨机托管任务、打断中的轮次拒绝；daemon 不可用也拒绝，show 仍可读。rm/set 登记 danger 走原审批卡。CLI 成功调 settingsChanged；App PUT 成功 bumpSettings。两端整段保存必须带 GET 原文 sha256 base，冲突 409 保留草稿、只更新 base。非 Heya 引擎的称呼由私有配置管理，App 只读；锁定任务 K3 拒绝命令和 Write/Edit 路径中的 habits.md、.heya/persona、past-call-names，并移除 remember-habits 指导。

第三轮修复：写入必须消费 PreToolUse 发的一次性许可（会话 + 当前批次 + 规范化参数 + set 全文，120 秒）；只有令牌不能写。rm/set 必须用户确认；同批有非用户消息的 add 也确认。卡显示 add/rm 原句，set 以新文本前 200 码点作 preview，并在 detail 中列出完整逐行新旧对比（删除行前加「- 」、新增行前加「+ 」、不变行省略）；Discord 正文也包含完整对比，沿用分段且末段带确认按钮；rm 再核对旧文件 base。set 仅支持可在 hook 看见全文的字面量输入，例如 `heya habits set - <<'HABITS'` 后接全文和独占行 `HABITS`；管道、脚本、输入文件不能领取许可。无座位表、无 seat 的本机主会话按付费会话处理，其余未知座位拒绝。App 两项独立加载，Mac 保留各字段脏草稿，settings_rev 变化重读，只有服务端字段与旧 base 不同时才更新 base、标冲突并在保存前提示核对；无关更新保留草稿与原 base；409 保留草稿。损坏文件需明确 reset:true，先验证新文本、在写锁内备份为 habits.md.broken-<时间>，再原子写入；对已正常文件 reset 回 409。锁定任务用配置私人目录和实际 HEYA_HOME（含 ~ 写法）识别共享写入；仍是尽力的守卫，不是 shell 沙箱。已有任务仍需新会话才刷新说明。

第四轮：不弹卡的 add 成功写入后，沿用 outbox notice 向该会话出口发送「已记下做事习惯：<那句>（不对就在设置里删）」，投递不阻塞流程，通知入队失败也不将已完成保存误报为失败。免费座位和锁定任务不带 remember-habits 指导；其余指导统一用 `heya habits add '<一句>'`。iPhone 普通保存与清空重写直接采用 PUT 响应更新界面，不额外 GET。
