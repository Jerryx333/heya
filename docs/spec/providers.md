# API 供应商

## API key 供应商（替代 magpie 适配层）

`src/providers/` 自己管理 API key，不安装、定位或执行 magpie。预设表 `presets.json` 本地读取，来源和核对日期逐项记录；`scripts/provider-presets.ts` 只供手工生成。`http.ts` 统一限制 15 秒请求、1MB 响应、不跟跳转，密钥仅在请求头，错误与响应打码。`probe.ts` 对每个所选 Agent 测 key、拉模型；404/405 改试 chat 模型清单，用预设的明确模型或本次已读模型清单首项做 1 token 兜底；两者都没有时不发生成请求，按前一步 HTTP 结果分类。

- macOS 的新 key 写入钥匙串：service `Heya API key`（开发可用 `HEYA_KEYCHAIN_SERVICE` 隔离），account 是供应商 id。`keychain.ts` 用 `security -i` 的 stdin 写入，读回比对；测试注入内存实现。配置、响应、错误只有前 4 + `…` + 后 4 的打码，短于 12 位是 `***`。
- `config.providers[id]` 只接受 `{name,preset?,endpoints:{chat?,responses?,anthropic?},keyMasked}`；拒绝明文 key 字段和带账号密码、查询、片段的地址。
- 余额由 `balance.ts` 识别官方端点，支持 DeepSeek、Kimi、智谱，其余 `unsupported`；自定义站同名不套官方接口。`BalanceCache` 的刷新策略不变。
- 旧账号兼容集中在 `legacy-magpie.ts`，只读 `providers.json`；固定检查 `~/.local/bin/magpie`、`/Applications/magpie.app/Contents/MacOS/magpie`、`$HEYA_HOME/magpie/bin/magpie` 旁的数据，再回退 `~/.config/magpie`，不搜 PATH、不执行程序。沿用 `.portable`、共享目录判定和链接跟随规则，不读 `XDG_CONFIG_HOME`。
- `heya magpie key <id>` 的早期分派保留，读上述兼容层：优先 `key`，否则 `keys[]` 首个非空字符串 / `key` / `value`；精确 id 优先，再认 `was`。成功 stdout 只有 key 和换行；缺 key、坏 JSON 等退出 1，stderr 不含 key。测试可用 `HEYA_MAGPIE_CONFIG_DIR` 指临时目录。兼容读取与迁移都不写 magpie 数据。

迁移（`src/providers/migrate.ts`）：daemon 持有启动锁后、初始化座位前等待一次迁移（与旧钥匙串纳入共用 10 秒总期限，钥匙串子进程随期限取消；记录、锁或备份异常保留设置页原因，后台继续启动）；`heya provider migrate` 和本机 `POST /api/ai/providers/migrate` 可重跑。先保留 `config.json.pre-1290`（已有不覆盖），只搬带 `magpie` 的账号；精确 id 优先，再按 `was` 合并分组。钥匙串同 id 不同值不覆盖，相同值接续断电重入；成功组只做一次 `writeRaw`，失败组原样保留。配置提交失败保留已写钥匙串供重跑；读钥匙串期间配置发生变化则拒绝覆盖。迁移锁防止多个入口同时迁移。只读旧数据，不迁未绑定供应商，结果报告未搬数量。

失败只存 `$HEYA_HOME/provider-migration.json` 的 `id/name/reason/at`，通知经现有 outbox，以供应商 id 与失败原因的稳定 source 去重。列表接口另带 `reasonCode`，Mac 按码取中英 locales（兼容旧后台已知原因，未知原因显示本地化重试提示）；通知称「连接工具」「API 密钥」。Mac 顶部用 `errorRowWith` 显示失败原因和「重试」，重试失败和同步被挡用 `errorRow`；重试后刷新供应商、账号与 Agent 页。添加页不再有 magpie 安装门槛，详情说明密钥存本机钥匙串，用量页 `unsupported` 显示「这家查不了余额」。离线覆盖见 `test/providers-migrate.test.ts`、`test/provider-routes.test.ts`、`apps/desktop/ai_provider_migration_test.go`。

## API 供应商接成 Heya 账号（替代 magpie 供应商接成 Heya 账号）

服务 `src/providers/service.ts`（`ApiProviders`），路由 `src/channels/app/provider-routes.ts`。现有请求、响应和错误码保持；列表新增 `migration: {failed:[{id,name,reason,reasonCode,at}]}`。删除 magpie 状态与安装接口。

- 新账号 `kind:'api'` 带 `provider:<id>`，`apiKeyCommand` 严格是 `['/usr/bin/security','find-generic-password','-s','Heya API key','-a',id,'-w']`（开发 service 随 `HEYA_KEYCHAIN_SERVICE`），id 必须一致且引用 `providers` 中的条目。旧 `magpie` 字段和 `heya magpie key` 命令继续接受，两字段互斥。每个所选 Agent 一个账号，claude 用 anthropic，codex 用 responses；不改订阅、免费号、ACP、派单。
- 添加：校验输入、Agent 能力和地址 → 对每个 Agent 验 key → 写钥匙串并读回 → 一次 `writeRaw` 写供应商和所有账号。失败撤回钥匙串；rename 后目录同步失败时先恢复原配置再撤回 key，无法恢复配置时保留钥匙串并明确报错。同一账户有新增绑定或接口时返回成功和已有 id，无变更时返回 `exists` 和已有 id；同 id 孤立钥匙串条目不覆盖。
- 换 key：先验证绑定的每个 Agent（无绑定时验证可用 Agent），验证失败不动旧 key；写钥匙串或配置失败恢复旧 key，恢复失败明确报告。
- 删除 / 去掉 Agent：绑定账号被座位或主会话用着就拒绝。删除先写配置去掉账号，再删钥匙串，最后去掉供应商记录；钥匙串删失败保留记录可重试。启停仍走原账号路径。修改中的并发请求拒绝，防止异步写互相覆盖。
- 错误分类沿用 401 `bad-key`、403 `forbidden`、402 或余额字样 `no-balance`、网络/超时 `network`、其它 `other`；配置与钥匙串失败 `config`，不回显原始异常。

### 供应商去重（更新）

新列表来自 `config.providers`，只有验 key 并存好钥匙串后才新增，magpie 登录型空 key 条目不进入新列表。旧密钥账号按读取命令分组，未迁的 `magpie` 账号继续可运行、可从 Agent 页管理。接口合同见 [app-api.md「供应商去重」](../app-api.md#供应商去重1284)。

### 两台 Mac 的供应商同步（后台）

后台 `daemon/index.ts` 仍在座位初始化前调用 `daemon/providers.ts:initializeProviders`，迁移、旧账号纳入和身份合并各自在接错范围内。Mac 在加载运行态账号前完成供应商和绑定合并，只提前为合并所需的凭据算指纹。Windows 候选把整理推迟到 Host 激活本版本且清空 pending 之后，在同进程执行。账号配置变化时走一次普通空闲重启，让新实例加载整理后的绑定。服务循环就绪后单并发补其余指纹，每八条校验配置并保存，关停取消，重启续跑。合并后为满足文件行数上限，将原进度消息转发函数原样移到 `daemon/progress-display.ts`，通道与行为不变。

- 供应商同步按 `(uid, agent)` 管带 `provider` 的 claude/codex API 账号的停用状态（两台账号名可不同）；`pause-sync` 沿目录账号的 `credential` 查配置，收、发和 `heya computer pauses push` 都跳过这些 `account:` 及其 `model:` 开关，已排队的旧信在发出前也剔除。其余账号、工具和模型（含强度）仍按名字同步，沿用决定 ；例外是供应商同步管理的账号下的模型开关（含强度）只留本机，不跨机同步。pi 账号仍按名字同步。跳过供应商管理的开关时不把版本记为已送达，去掉 `provider` 后补发当前状态；跳过项不占用每批额度。配置纳入可早于后台空闲重启，开关同步每批收信在事务外读一次当前配置，发信在会话打开后读一次再检查；读取失败只暂缓开关信，任务信照常收发。验收：`test/pause-sync.test.ts` 覆盖同名不同供应商的模型隔离、发送、接收、首次对齐、排队后纳入、退回按名字管理、pi 账号和配置读取失败；既有供应商同步测试覆盖按供应商绑定的停用传播。

- `providers/sync.ts` 管 `$HEYA_HOME/provider-sync.json`（原子写、0600、无密钥）：随机 uid 映射本机 id；def、key、agents、disabled、catalog、deleted 分组携带 `{ms,count,device}` HLC，组内大者赢。删除永不复活，墓碑长期保留，重新添加用新 uid。墓碑在同步线路只含 uid、凭据世代及可选指纹、key 和 deleted 的 HLC。落盘按 254d1f71 的校验补齐固定占位组，不携带原定义、账号、停用或目录。待确认删除存入旧版忽略的顶层字段，回滚时该记录采用已应用的活动版本。账本打开时原子转换。desired 与 applied 分开保存，缺 key / 写入失败的远端状态不会被误当成本机编辑。快照规范化排序后计算 SHA-256 `providersRev`，本机映射、失败状态不参与摘要。
- 账号级非密钥设置随供应商同步：快照每条记录可带第七组 `settings`，值为 `{claude?:{smallModel?,webSearch?}, codex?:{…}}`，来自本机该供应商在这个 Agent 下的账号；同一 Agent 多账号时只同步第一个账号的设置（按配置里的顺序，发方只取它、收方只写它，其余账号不动）；只带 `webSearch`、`smallModel`，不带 `apiKeyCommand`，`baseUrl` 仍由 endpoints 推。这一组和其它组一样带 HLC、大者赢，进 `providersRev`，所以补上或改动后对方下一拍就会拉。这一组按 Agent 出行：本机这个 Agent 确有值，或上次发过、应用过它的行而现在清掉了（发空行 `{}`，即明确清除）才出行；从没设过的 Agent 不出行。收方新建或更新这个 Agent 的第一个绑定账号时照写：组里有这个 Agent 的行就以它为准（行里没写的项清掉，空行即全清），组里没有这个 Agent 的行就不动本机值；`webSearch:false` 只写给 codex（同 `config/accounts.ts` 的校验，claude 的 false 整份快照拒收）；写完沿既有路径等空闲重启，Codex 才会带上 `-c web_search="disabled"`。整组缺失（旧版对端）视为不改动，不清除本机已有值；本机所有 Agent 都从没设过、也没应用过对方的值时不发这一组；「没设」在整组和单个 Agent 两个粒度上都不会盖掉另一台。旧版收方会把这组当未知字段存进账本并记成已应用但不写账号，所以新版另用账本的 `settingsApplied` 记本机真正写过的那份，升级后第一次拉取补写账号。旧写法纳入和 magpie 迁移原样保留账号上的这两项。验收：`test/provider-sync-settings.test.ts`（含只设一个 Agent 不清另一个、明确清除跟随、多账号只写第一个）、`test/providers-migrate.test.ts`。
- `providers/key-seal.ts` 用一次性 X25519、HKDF-SHA256、AES-256-GCM；AAD 严格为 `uid|keyRev|发方|收方`。只在签名 peer 会话内在线取 key；不走任务信封、`computer_outbox` 或离线消息。服务端确认最新且本机已应用的 keyRev，过期或尚无 key 返回 409。
- `ApiProviders.applyRemote` 与本机操作共用忙锁；先解封并校验凭据和元数据，再合并意图并写钥匙串读回，一次 `writeRaw`（含 `reconcileAgentAccounts`、目录模型），写 pauses，沿既有路径等空闲重启。不重新向供应商验 key。失败先撤配置再撤 key；配置无法撤回时保留仍被引用的 key，状态为 `key-pending/keychain/config/in-use/local-missing`，固定原因只提醒一次。
- 远端停用、移除 Agent 或删除遇到在用，立即向对应目录账号写 pauses，挡住新活；已在跑的会话不打断。原配置和 key 保留，下一拍在空闲后应用。账号名不跨机复制，按 uid、Agent 绑定本机账号。
- 保守边界（待确认）：主聊天的 main 选择仍引用待删账号时继续保持 `in-use`，提示先切换主聊天账号；不自动选择其他账号，避免 `activeAgentConfig` 因 main 失效而拒绝启动。切换后下一拍补删除。
- 旧账号自动纳入：钥匙串只允许字面 argv `/usr/bin/security find-generic-password -s <svc> [-a <acct>] -w`；先备份 `config.json.pre-provider-sync`，读旧 key、写 `Heya API key/<id>` 并读回，一次配置写入保留账号名。codex 的 baseUrl 推 responses，claude 推 anthropic。旧钥匙串项不删；首次引导生成的本机私有密钥文件也按固定文件名直接读取纳入，保留备份路径；其他命令不执行，列表 `sync.legacy` 给出原因；pi 本机条目不传播。
- `computers/providers.ts` 接线两条原验签路由：`GET /api/computer/providers-v4`、`POST /api/computer/provider-key-v4`；电脑功能须开、对端须是同账号未吊销 host 且 mode=peer。`Directory` 在约 15 秒状态拍检测 rev 变化后拉快照，失败不确认 rev、后续拍重试；旧路由 404 静默。`known.json` 固定公钥变化时阻断供应商同步并给出可显示原因，不自动信任新公钥。
- 状态新增 `features:['provider-sync-v4',…]`、`providersRev`、`subscriptions:[{kind,account,label,signedIn,identity?}]`；订阅登录状态由本机检测，ChatGPT 本机仅读账号标识并转成定域摘要，状态不传凭据或路径。列表新增 `sync:{pending,warnings,legacy,blocked}`、`elsewhere:[{computer,kind,label,localAccount?,here:'missing'|'signed-out'|'signed-in'}]`；远端订阅只留内存、45 秒过期不给。Claude 按家，ChatGPT 按已核实账号，缺失时按家，均以本机检测为准，不自动写订阅账号。
- 按[供应商账户身份](../design/provider-identity.md)对齐 uid。同家且经指纹证明持有相同密钥才合并并补齐接口，缺少凭据证明则保持独立。迁移前备份配置，保存配置后清理重复密钥，保留账号引用；退役边仅含源和目标 uid、家标识和源指纹。家标识使用内置预设或规范化地址的 SHA-256 摘要。首次接收边须在本机证明两端同家、持有相同凭据，目标未经核验时保留本机账户和密钥。已核验的方向可用于之后的轮换，旧版退役边和 UID 别名仅保留为本机复核线索；规范 UID 上等待应用的删除在迁移后继续，无法确认的删除保留墓碑、本机配置和引用并显示「待确认」。旧源活动记录须用核验过的凭据复核源世代和规范 UID 墓碑，独立换钥可继续同步。仅双方支持 v4 时交换供应商快照。明确删除记录才发布墓碑，配置回滚缺失标 `local-missing` 等待补回。同步账本按协议字段投影并清理旧未知字段，等待取 key 的未经验证记录只留内存；状态复用 Store 和 rev 缓存，配置、pauses、账本变化才重算，无变化不落盘。取 key 忙时 423，显示「对方忙，稍后自动重试」；非在用等待的失败撤回本次 pauses。同步通知按供应商名字显示，Mac 展示 warnings 和 legacy；free 账号不纳入。
- `sync.pending.source` 从 key 组时钟的来源设备查电脑目录显示名，未知或本机不带；本机 `POST /api/ai/providers/<id>/sync-retry` 强制重拉对方快照，仅合并和应用所选供应商，不受已读 rev 缓存跳过。没有待处理返回 409，无法重拉返回 502，正常重试返回新的 `sync`（失败仍保留 pending）。Mac 缺 key 行显示来源电脑（未知保持通用文案），钥匙串 / 配置失败可手动重试，请求中显示「正在重试…」并禁用，完成刷新供应商和 Agent。
- 设置页的「待确认」支持对已确认本机绑定及世代的记录确认删除，对仅有远端记录的条目确认保留隔离。绑定或世代证据不足的旧删除按原 UID 审阅，可保留本机账户并归档该旧删除，归档跨重启有效。隔离结论跨重启保存，同一凭据和相关墓碑证明复用结论。
- 限制：取 key 要两台同时在线；持有新 key 的电脑关机时另一台等它回来。签名时钟差超过 60 秒只能显示连不上。这两种提示与重试已接入 Mac App。
- 离线证据：`test/provider-sync.test.ts`（HLC / 墓碑、密文篡改、两实例经签名假 peer 的完整生命周期、失败撤回、全文泄漏扫描），`provider-sync-peer.test.ts`（鉴权、固定公钥、404、订阅过期），`provider-sync-legacy.test.ts`（旧写法、保留账号和 pi、失败与幂等）。

Windows 供应商密钥由 `HEYA_HOME/provider-keys/key-<id>.secret` 保存，并由 `node.exe <heya>/src/cli.ts read-secret <id>` 读取。写入先用 `icacls` 保护并复查空临时文件，再写入密钥并原子替换目标。私有 DACL 只允许所属 SID 和 SYSTEM；读取校验同一打开句柄的类型、链接数与大小，并限长读取。配置校验要求命令与供应商 ID 一致。迁移归档排除这个目录。
