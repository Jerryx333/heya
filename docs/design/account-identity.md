# 账号按真实凭据去重

以下为工作单 43 的设计原文。

【问题】Anthropic 下菜单有 5 个账号（Claude、Claude · Opus 5.5、Claude 官方 API、官方额度、Claude 订阅），实际只有一份 Claude 订阅登录和一把 Anthropic API Key。ChatGPT 订阅在名录里 5 个账号，DeepSeek 3 个。
【事实】(1) 一次运行=凭据×工具×模型×强度×权限(rw/ro/text)×电脑，老板只在意凭据、模型、强度。(2)  迁移时每个旧座位成了一个账号，账号=凭据×配方×旧座位名。逐项比对 ~/.heya/agent-tools.json：重复账号唯一差别是 ro_only——private-0e0f4fae… 是 ro_only 版 claude-code，private-9f91b557… 是 ro_only 版 codex，private-83f53fac… 与 claude-code 只差 ro_only:false；private-7497d6a4…（codex-cm context-mode 试用）和 private-1ab55060…（本机对照）是 11-06～11-13 的试用，已结束、不在派单名单。(3) 同一 1Password 条目的 API Key：*** 标 credits，claude-code/anthropic-api、claude-api/claude-direct 标 metered；src/models/bindings.ts rank 让 credits 免确认排在 metered 前——推断订阅不可用时 Auto 会免确认用这把 Key。(4) 只读本来就有：配方带 argv_ro，seat_alias 有 mode 列（claude、claude-api、codex-sol、codex-astra、qwen 为 ro）。(5) 引用旧账号的地方：seat_alias（claude-opus→claude-code/claude-93cd71a3:claude-fable-5-2@medium、claude-sonnet→claude-93cd71a3:claude-opus-5-5@low、claude-write→claude-30c3d2e8:opus、claude-api→claude-code/claude-api:claude-opus-5-5 ro、claude-api-main→anthropic-api:claude-opus-5-5@medium、codex-sol→codex/chatgpt-e9bffd83:gpt-6.1-sol@low ro、codex-astra→chatgpt-bb0d6e1f ro、codex-sol-cm/codex-sol-ctl→试用账号、deepseek-flash→pi/deepseek-flash），agent_choice（lane:check 主选 claude-code/claude-api:claude-opus-5-5、备选 codex/chatgpt-e9bffd83；default:<agent>/<account> 各行），seat_roles（只用旧名），agent_tasks.seat（开着的  claude-93cd71a3、/ claude-30c3d2e8）。
【目标】A 身份 accountIdentity：api/native-api 用规范化 (baseUrl, apiKeyCommand)（~ 展开、去尾 /），inline run.account.api 同样；订阅（claude/chatgpt kind 或无 credential 的默认登录）用 (runner 家族, 登录目录：codex_home 或 env 的 CLAUDE_CONFIG_DIR/CODEX_HOME，未设为默认)；带 endpoint、freeOnly、判断不了的身份就是自己。菜单、Auto 排序、按量确认、计费显示都按身份。B 名录一个(工具,身份)只一个账号；同身份不同工具可并存但对外一行；reconcileAgentAccounts 和 Agent 页新增遇同工具同身份复用不新建。C 只读是派单模式：删只差 ro_only 的私有配方，ro 旧名在 seat_alias 记 mode=ro 并在派单时强制，rw 请求打到 ro 旧名要拒。D 迁移（按 A 自动算，不写死 id，两台各自跑）：claude-code/claude（配方改 claude-code）←claude-93cd71a3、claude-30c3d2e8（模型/强度并集，保留 opus 简称）；claude-code/anthropic-api←claude-api；claude-api/claude-direct 保留（直连工具，菜单与 anthropic-api 合一行）；codex/chatgpt←chatgpt-e9bffd83、chatgpt-bb0d6e1f；下架 chatgpt-42bb8362、chatgpt-73ab64cd（旧名标停用）；pi/deepseek←pi/deepseek-flash。留下的账号优先有 credential 引用的、其次引用最多的。E 旧账号→新账号别名在 parsePickKey 之后所有解析入口统一换（resolveName、seat_alias、任务 seat、跨机交接收到的 pick），历史任务行不改；agent_choice lane/default 和 seat_alias 目标由迁移改写。F 菜单账号栏按身份一行，行名用凭据名（Claude 订阅、Claude 官方 API、ChatGPT 订阅）；同身份多工具只一行，任务用 CLI，会话已在直连的留直连；只剩一个身份时账号栏不出。G 同身份 cost 统一取最贵（metered>credits>subscription）；派单评审走派单、不经新建任务按量确认，保持现状并有测试。

## 实现核对

- `seat_alias` 的实际权限列名为 `ceiling`，不是原文中的 `mode`（`src/agents/legacy.ts`、`src/agents/mode.ts`）。沿用已有列，无需改库字段。
- 不运行任何取密钥命令；身份只摘要凭据引用和登录目录，不输出命令或密钥。


## 副本迁移与回退

先复制（不打印配置）：`mkdir -p /private/tmp/heya-account-copy`，`cp ~/.heya/config.json ~/.heya/agent-tools.json /private/tmp/heya-account-copy/`，`sqlite3 ~/.heya/heya.db ".backup /private/tmp/heya-account-copy/heya.db"`。用 Node 26 执行 `node scripts/migrate-account-identity.ts --home /private/tmp/heya-account-copy --dry-run`，检查后去掉 `--dry-run`，再次执行应为 `no changes`。默认拒绝线上 HEYA_HOME，只有显式 `--live` 可原地迁移；不执行密钥读取命令。

应用前在副本 `backup/account-identity-<时间>/` 保留 config.json、agent-tools.json 和 SQLite backup。中断后保留 `account-identity.pending.json`，重跑补齐；备份和试用配方均不删。回退时确保副本没有使用者，把上述三份备份一起复制回副本根目录，清掉副本的 heya.db-wal/heya.db-shm 和 pending 文件；不只还原配置。线上部署和回退另行授权，本单不操作线上、不重启。

## v3 补充身份规则与失效别名清理

同一 runner、同一有效 template（账号 `run.template` 优先于工具 `template`），均无 credential、`run.account`、env 登录目录覆盖时，视为同一工具自带的同一份默认登录（例如工具自己维护的 auth.json）。没有有效 template 或存在无法确认用途的 env 覆盖时，各自保留身份；不读取环境引用的值或登录文件。同模板中只有模型不同不另算身份。现有 API 引用和 Claude/Codex 登录目录规则不变。

据此 `pi/deepseek-flash` 合入 `pi/deepseek`，旧名 `deepseek-flash` 指向 `pi/deepseek:deepseek%2Fdeepseek-flash`；由现有凭据引用优先、名字的字典顺序选择保留账号（不依赖本机引用次数），不硬编码 DeepSeek ID。sample-provider 的 pi/pi 与 omp/omp 使用不同 template，保留两个工具和两个菜单身份；菜单只有能够判定同凭据时才合为一行。

别名先解析旧账号到新账号，再检查目标账号是否存在。不存在且无任务 seat 引用的 `seat_alias` 行删除，打印 `remove alias <名字> [<用途>]`；任何历史任务（含已关闭任务）的 seat 或 lead 仍引用该名字时，保留所有用途行，仅打印 warning。warning 不计入 changes，只有警告的重跑仍输出 `no changes`，历史任务行不改。

## 工作单 56 评审修正（2026-11-16）

本节按本单授权更新原文 D「其次引用最多」：保留账号固定为有 credential 的优先，其次 ID 字典序最小，两机不再因本地任务数不同而选不同账号。原文权限列 mode 的转述仍以实际 ceiling 为准。

- 普通写配置只在新增凭据时复用同工具同身份，绝不整体去重；`account-identity-v1` 未 done 时也不会触发隐式迁移。整体合并只在本迁移规划中执行。
- 默认工具登录身份的 digest 包含除 template 外的 run 字段，template 使用有效模板；不读取执行迁移进程的 CODEX_HOME/CLAUDE_CONFIG_DIR。不同 provider、执行约束保持独立。
- ro_only 模板归一只给 change/check/research 补 ceiling；`*` 保留，另外补三个用途的行，main 不受新增限制。历史任务引用的失效别名保留并告警，运行表跳过目标账号不存在的别名；试用旧名仍使用 prepared 中 disabled 行。
- 暂停（account/model）及 source_prefs 全部改写到新账号。暂停冲突打印并保留暂停、since 取最早；偏好冲突打印，trusted 取交集（creditsMode 一列随  删除）。计划与 pending 恢复均校验 validateCatalog 和完整 buildRuntimeTable；dry-run 校验失败不写入。
- iOS 新任务只在 LeadPanel 合并，键为 identity+model+effort；先分启停组。DispatchPanel 和后端派单列表不跨工具合并。任务详情从完整 seats 补回当前直连，再按同键保留；Mac 设置主聊天不按身份合并。新任务同身份优先 CLI，即使主聊天在直连上；直连不显示无效的 CLI 强度。
- 菜单名称由后端凭据 label 生成；API identity 是不透明摘要，无需向客户端提供凭据引用。跨机 start、后续 selection 和搬家均原样发送旧名或旧账号 key（Store 已投影为 lead 时仍读原始 seat），接收端各自 resolveName 后比较；不改变  协议字段。
- 只读旧名拒 rw 使用 dispatch-shape、executed=false、repair={scope:readonly-mode-flag-only,maxRetries:1}。只允许补 --ro/--text，其他参数不变，重新走完整守卫；纯文字旧名须 --text。共享 aiw `docs/reference.zh-CN.md:684` 目前仅授权 dispatch-shape 修传递格式、权限拒绝不授权重试，与此许可措辞不一致；本仓库不修改共享规则，待主会话协调。
- 点名选型键派单同样用 dispatch-shape、executed=false，repair={scope:seat-transport-name-only,maxRetries:1}：提示里给出本条模式对应的 aiw 行名（`transportName(pick, mode)`），只许换座位名，其他参数不变，重新走完整守卫。

## 线上原地迁移流程（本单不执行）

不要把副本数据库拷回正在运行的线上。顺序固定为「停后台 → 原地迁移 → 重建运行表 → 起后台」。两台各在自己的目录执行，不传凭据值。

1. 在维护窗口用该机既有 LaunchAgent plist 停止 `ai.heya.daemon`（`launchctl bootout gui/$(id -u) ~/Library/LaunchAgents/ai.heya.daemon.plist`）；确认没有备用实例自动接管。不要停 herdr-core，也不要用 restart 代替停止。
2. Node 26 执行 `node scripts/migrate-account-identity.ts --home ~/.heya --live --dry-run`，检查冲突及完整运行表校验；确认后去掉 --dry-run。脚本在打开数据前检查 daemon.lock 与 guard，真跑持有同一把锁直到落盘；后台未停则失败。记录 backup 路径。
3. 仍停着时重建运行表（仓库根执行，使用迁移后配置）：
   ```sh
   PATH=/opt/homebrew/bin:$PATH node --input-type=module -e '
   import { join } from "node:path";
   import { homedir } from "node:os";
   import { Store } from "./src/store/index.ts";
   import { readConfig } from "./src/config/index.ts";
   import { refreshAgentRuntime } from "./src/agents/runtime.ts";
   import { acquireLock } from "./src/daemon/lock.ts";
   const home = join(homedir(), ".heya");
   const release = acquireLock(join(home, "daemon.lock"));
   let store;
   try { store = new Store(join(home, "heya.db")); refreshAgentRuntime(store, readConfig(home)); }
   finally { store?.close(); release(); }
   '
   ```
   再跑迁移应输出 no changes。重建失败保持后台停止，检查或回退。
4. 用同一 plist `launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/ai.heya.daemon.plist` 起后台，再用 `bin/heya status --json` 核对 startedAt、主聊天和分工；不在本任务中操作。

回退：先 bootout 并确认 daemon/备用均已停，按 `docs/deploy.md:155-166` 的回滚前检查确认 `$HEYA_HOME/agent/spool` 为空、`agent_requests` 无 sending/sent 在途轮次（有则按部署文档收尾，再停止重查），保留失败现场；从同一次 `backup/account-identity-*` 把 config.json、agent-tools.json、heya.db 一起恢复（会丢迁移后新增写入，须维护窗口决定），删已停止库的 heya.db-wal/heya.db-shm 与 pending 文件，移除派生 runtime/aiw-seats.json，恢复对应旧代码后 bootstrap；启动重建旧运行表，核对 status 和别名。不要只还原 JSON，也不要在存活 WAL 上覆盖数据库。daemon.lock/guard 不删。

## 工作单 56 v2 补充（2026-11-16）

- 新凭据复用无凭据旧账号时记录 `keepWithoutCredential: true`；删除凭据只解除引用，保留账号、模型、别名和选择。仅靠凭据新建的账号仍沿用原删除保护；合并时保留已有标记。
- daemon 读配置/密钥前及取得所有权锁后检查 pending 文件与 `account-identity-v1=db-done`，半迁移拒绝启动；普通账号配置写入口也拒绝半迁移。迁移计划记录数据库源摘要，应用时在 BEGIN IMMEDIATE 内复核，不一致回滚并要求重跑；JSON 在事务内及写前核对摘要。维护窗口仍须停止其它配置写入。已知错误码原样输出，未知错误只输出固定遮盖文案。
- 中断后保持后台停止并重跑迁移脚本完成 pending，不手删 pending 放行后台。`account-identity-source-changed` 在写库前回滚，移除未应用的 pending，保留备份，停下其它配置写入后重跑。数据库已提交后检测 JSON 变化则保留 pending，人工核对或整体回退，不覆盖新配置。
- 主聊天 main.label 和菜单行共用凭据 label 的显示规则。

## 工作单 56 v3 补充（2026-11-16）

- canMain 使用每工具账号的主聊天代表行，不做跨工具身份合并；同身份直连与 CLI 都能切回，当前主聊天那一行始终 canMain=true。canLead 继续同身份优先 CLI，派单保持每工具一行。
- 新凭据挂到旧默认登录时同时记录 credentialFallback={label,cost}；后续改凭据名、普通配置写入、显式迁移合并保留该快照，移除凭据后恢复并清掉快照。旧 keepWithoutCredential 没有快照时仍可解除引用，原值无法倒推。
- 迁移错误保留已知错误码；Invalid config: 后为单个字段路径时按前缀和字段格式放行，不放行附带值、换行或任意消息。
