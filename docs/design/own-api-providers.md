# API key 按量付费供应商：Heya 自己实现

老板 2026-11-23  定：去掉对 magpie 的依赖，Heya 自己存 key、维护预设地址表、测 key、拉模型清单、查余额。两份设计骨架（Claude 座位、Codex 座位）比过：以 Claude 那份为底，补进 Codex 那份的网络安全约束、预设出处记录和迁移失败的判定。

## 验收标准（老板已确认）

1. 设置 → AI → 供应商「用 API key · 按量付费」功能不倒退：选预设或自定义地址、填 key、试一下并添加、换密钥、拉模型清单、给 Claude Code / Codex 开关、删除；界面看不出换了实现；Claude Code 和 Codex 用这个 key 真实跑通。
2. 新 key 只存 macOS 钥匙串；配置、日志、错误、接口返回只出打码（前 4 + 后 4，短于 12 位 `***`）。
3. 没装 magpie 也能完整用；删掉 magpie 定位、安装、调用层和界面上装 magpie 的提示。
4. 已通过 magpie 加的供应商，升级后首次启动自动把 key 搬进钥匙串、账号改新写法，Agent 照常能用；失败保留原样并告诉老板哪家没迁成；两台 Mac 各自迁。
5. 余额先做 DeepSeek、Kimi、智谱，其余写「这家查不了余额」。

不碰：订阅号、免费号、ACP、派单。

## 模块

新目录 `src/providers/`，替换 `src/magpie/*` 和 `src/setup/magpie-account.ts`：

| 文件 | 职责 |
|---|---|
| `keychain.ts` | 写：`security -i`，key 只从 stdin 进（使用无 setup 依赖的 `keychain-command.ts` 的 `keychainLine`），带 `-T /usr/bin/security`；读、删：`find-/delete-generic-password`。可注入，测试用内存假实现。写入后读回比对。 |
| `presets.json` + `presets.ts` | 预设表：`{id,name,group,chat?,responses?,anthropic?,keysUrl?,balance?,source,checked}` |
| `http.ts` | 统一的注入式 fetch：15 秒超时、响应大小上限、key 只在请求头、跳转到别的 host 时不带凭据（不跟随）、错误文本过打码 |
| `probe.ts` | 测 key、拉模型清单 |
| `balance.ts` | DeepSeek、Kimi、智谱余额；其余 `unsupported` |
| `service.ts`（`ApiProviders`） | 方法与 `MagpieAccounts` 一一对应；`classifyHttp`、`shownEndpoints`、`accountBase`、`accountInUse` 原样搬 |
| `migrate.ts` | 从 magpie 迁移 |
| `legacy-magpie.ts` | 只读 magpie 的 `providers.json`（目录规则沿用 `locate.ts`，只看固定位置，不执行任何程序） |

## 接口合同

不变：`GET /api/ai/presets`、`GET|POST /api/ai/providers`、`POST /api/ai/providers/<id>/(key|models|agents|disable|enable)`、`DELETE /api/ai/providers/<id>`、`GET /app/usage`，出错码表不变。
只加字段：列表返回加 `migration`（`{failed:[{id,name,reason,at}]}`）；余额 `error` 加 `unsupported`。
删掉：`GET /api/ai/magpie`、`POST /api/ai/magpie/install`；Mac 同一版本一起改。

## 数据

`config.json` 新加一节 `providers`，和 `accounts` 在同一次 `writeRaw` 里原子写：

```
"providers": { "<id>": { "name", "preset"?, "endpoints": {chat?,responses?,anthropic?}, "keyMasked" } }
"accounts":  { "<账号>": { "kind":"api", "agent":"claude|codex", "baseUrl", "provider":"<id>",
               "apiKeyCommand": ["/usr/bin/security","find-generic-password","-s","Heya API key","-a","<id>","-w"] } }
```

- 钥匙串：service `Heya API key`（开发 PAL_HOME 用 `PAL_KEYCHAIN_SERVICE` 区分），account 为供应商 id；login 钥匙串不跨机同步。
- 账号校验：带 `provider` 的账号，命令必须正好是上面 7 段且 id 对得上；`magpie` 字段仍接受（没迁成的账号），两者不能同时出现。
- 交给 Agent：`src/agent/api.ts` 的 `claudeApiSettings`（apiKeyHelper）和 `codexApiConfig`（auth.command + args）本来就吃 argv，不用改。
- 暴露面：任何本机进程能跑 `security` 读到 key，与现在能跑 `pal magpie key` 相同，不变差。

## 预设表

现有 `src/magpie/preset-apis.json` 只有 0/1 能力标记、没有地址。用改写后的 `scripts/magpie-presets.ts` 从 magpie 源码 `internal/provider/presets.go` 一次性抽出地址（MIT，保留版权说明），之后手工维护：每条记 `source`（官方文档链接或「magpie presets.go」）和 `checked`（核对日期）；去掉推广参数（如 `aff=`）、本地组和 `remote-magpie`；多区域只取默认。组名和 id 不变。结构测试：有 anthropic 地址才标 claude，有 responses 才标 codex。不在线自动更新。

## 网络请求

- 测 key（添加、换 key）：对所选每个 Agent 各验一次。claude：`GET {anthropic}/v1/models` + `x-api-key`；codex：`GET {responses}/models` + Bearer；404/405 改试 `{chat}/models`，再不行发一次 `max_tokens:1`。验过才写钥匙串；换 key 验不过旧 key 不动。
- 模型清单：解析 `data[].id`，输出 `<id>/<model>`。
- 余额：DeepSeek `/user/balance`；Kimi `/v1/users/me/balance`（.cn 人民币、.ai 美元）；智谱路径实现前对照 magpie `zhipuBalanceSource` 核实；自定义地址即使同名也不套用；`BalanceCache` 不动，只换数据来源；`unsupported` 不当读取失败。
- 错误分类沿用：401 bad-key、403 forbidden、402 或余额字样 no-balance、连不上/超时 network、其余 other；测 key 404 记 other「地址不对」。

## 迁移

daemon 启动时、座位初始化之前同步跑（上限 10 秒），另有 `pal provider migrate` 手动重跑：

1. 迁移前把配置备份成 `config.json.pre-1290`（旧版不认 `provider` 字段，降级要用）。
2. 带 `magpie` 字段的账号按供应商 id 分组（`was` 别名照认）。
3. 读 key（沿用 `providers.ts` 取第一个非空 key 的规则）。读不到记失败：「没找到连接工具的数据」「这家没有 API 密钥」「数据读不懂」。账号绑着却找不到数据，必须记失败，不能当空成功。
4. 写钥匙串（`-U`）并读回比对；钥匙串里已有同 id 不同值记失败，不覆盖。
5. 一次 `writeRaw`：写 `providers[id]`、去掉这些账号的 `magpie` 字段、改写 `apiKeyCommand`；账号名、label、停用状态不变，座位不受影响。

- 幂等：以账号上还有没有 `magpie` 字段为准；中途断电重跑能接上。
- 不写 magpie 的任何数据。
- 失败记进 `$PAL_HOME/provider-migration.json`（只存 id、名字、原因、时间），列表接口另带稳定 `reasonCode`，Mac 按码取中英 locales（兼容旧后台已知原因，未知原因显示本地化重试提示）；界面与通知称「连接工具」「API 密钥」。同一失败只提醒一次；Mac 供应商页顶部「X 没迁成：原因 · 重试」；没迁成的那家 Agent 照常能用（旧 `pal magpie key` 改为读 `legacy-magpie.ts`，至少保留一个版本）。
- magpie 里有、但没接成 Heya 账号的供应商不迁（Heya 从没用过它们），迁移结果里写一句「magpie 里还有 N 家没接到 Agent，没搬」。
- 两台 Mac 各自迁；没有 magpie 数据又有绑定账号的那台报失败。

## 要删、要改

后端删：`src/magpie/*`、`src/setup/magpie-account.ts`、`src/channels/app/magpie-routes.ts` 及对应测试和 `fixtures/magpie/`。
后端改：`src/daemon/index.ts`、`src/channels/app/index.ts`、`src/setup/account.ts`、`src/config/accounts.ts`、`src/settings/items.ts`、`src/channels/app/usage-routes.ts`、`src/cli.ts`；文档 `docs/spec/providers.md` 两节、`docs/app-api.md`、`docs/design/seats.md`。
Mac：`ui_ai_add.go` 去掉 magpieReady / installMagpie / aiMagpieCard 和相关判断；`ui_agents_connect.go`；`internal/palapi/providers.go`、`provider_add.go`；`internal/appstate/provider_add.go`、`providers.go`；文案 `aiAddMagpie*`、`aiAddInstallFailed`、`aiProvidersUnreadable`、`aiAddGroupRemote` 并重新生成 `catalog_gen.go`；新加迁移失败提示条、`ui_ai_usage.go` 写「这家查不了余额」；`docs/feature-map.md`。

## 测试

- 单元：钥匙串假实现断言 key 只在 stdin、不在 argv；分类表（401/403/402/404/超时/余额字样）；跳转不带凭据、超大响应截断；三家余额样例解析；账号校验新旧写法。
- 迁移：临时 HOME 放各种 `providers.json`（`keys[]`、`was`、坏 JSON、缺 key、缺文件但有绑定）；连跑两次一致；部分失败时成功的改了、失败的原样；用随机 key 全文搜配置、日志、接口返回、提醒，只能出现打码。
- 路由：沿用 magpie-routes 测试的请求和断言，接口合同快照不变。
- Mac：`go test ./...`，截图核对添加页、详情页、用量页、迁移失败提示条。
- 真机（老板的 key）：没装 magpie 的环境添加后 Claude Code、Codex 各跑一轮；装过 magpie 的升级迁移后再跑一轮；另一台 Mac 同样。

## 三个最大风险

1. 测 key 不准（很多兼容地址没有 `/v1/models`）：逐级改试、1 token 兜底；三家主力预设人工实测。
2. 钥匙串取不到（launchd 启动、钥匙串锁着、SSH）：写入带 `-T /usr/bin/security`；启动自检；取不到时座位故障记为 auth，界面写「钥匙串里取不到 key」，不说成 key 错了；绝不回落明文。
3. 迁移丢 key 或弄坏配置：先写钥匙串并读回，配置一次原子写，迁移前备份，不碰 magpie 数据。

# 追加：两台 Mac 同步按量供应商、订阅显示「这台还没登录」

老板  原话：「这种按量的、订阅的我其实是希望两个电脑都支持用，因为不依赖电脑。」两份骨架（Claude、Codex 座位）比过：以 Claude 那份为底，补进 Codex 那份的公钥变更阻断、墓碑长期保留、远端停用时的在用处理、订阅状态以本机为准。

## 追加验收（老板已确认）

6. 任一台添加按量供应商，另一台供应商列表自动出现，分工「添加备用」里也能选到。
7. 一台换密钥或停用，另一台跟着变；另一台当时关机，开机后补上（前提：持有新 key 的那台此时在线，见「限制」）。
8. 密钥只存各自钥匙串，同步途中和界面只出打码。
9. 订阅登录凭据不同步；只在一台登了时，另一台供应商列表标「这台还没登录」并给登录入口。

## 通道

用现有 `/v3/peer` 签名会话（`src/computers/peer.ts`、`directory.ts`），不用 ssh、任务信封（`computer_outbox` 正文明文落库且 28 天过期）、云中继（不存离线消息）。
- 每台状态加 `providersRev`（本机供应商快照 sha256）和特性标记 `provider-sync-v1`；对方拉状态（约 15 秒）发现 rev 变了就 `GET /api/computer/providers` 取快照合并。
- 密钥单独 `POST /api/computer/provider-key`，只在线时取。
- 鉴权全沿用：设备签名 + `verifyPeer`（时差、吊销、重放）、同账号名单、X25519 + AES-256-GCM 隧道、`known.json` 固定公钥。另加：电脑功能开着、对方 `mode==='peer'`。
- 对方公钥和已固定的不一致：停止供应商同步，界面提示需重新确认，不自动信任新公钥。

## 数据

`$PAL_HOME/provider-sync.json`（0600，无任何密钥），`config.json` 结构不变。每个供应商一条：`uid`（随机，映射本机 id）、`def`（name/preset/endpoints）、`key`（keyRev/keyMasked）、`agents`（claude|codex）、`disabled[agent]`、`catalog`（agentId、models）、`deleted` 墓碑。
- 账号名不同步，本机按 `(uid, agent)` 找账号。
- 账号级非密钥设置（工作单 443）：可选的 `settings` 组按 Agent 带 `webSearch`、`smallModel`（来源是本机该供应商对应账号；不带 `apiKeyCommand`，`baseUrl` 由 endpoints 推），同样按 HLC 合并、进 `providersRev`。收方新建或更新账号时写上，`webSearch:false` 只对 codex 合法。旧版对端没有这组时不改动、不清除本机已有值；本机从没设过时不发这组。组内按 Agent 出行：确有值，或曾发过/应用过这个 Agent 的行而现在清掉（发空行，明确清除）才出行；从没设过的 Agent 不出行，收方对缺行的 Agent 不动本机值。同一 Agent 多账号时只同步第一个账号的设置（配置里的顺序，发方只取它、收方只写它，其余账号不动）。旧版收方只会把它当未知字段记下而不写账号，所以新版用账本里的 `settingsApplied` 单独记「本机真正写过的那份」，升级后补写。起因：帮手电脑的 mistral 是 `webSearch:false`，同步到主力 Mac 后丢了，Codex 带 web_search 工具被 Mistral 拒绝（3051）。
- 供应商同步按 `(uid, agent)` 管带 `provider` 的 API 账号的停用状态（两台账号名可不同）；`pause-sync` 沿目录账号的 `credential` 查配置，收、发和 `pal computer pauses push` 都跳过这些 `account:` 开关，已排队的旧信在发出前也剔除。其余账号、工具和模型（含强度）仍按名字同步，沿用。
- 每组字段带 HLC（毫秒 + 计数）和设备号，大者赢；两台同时换 key 后写赢，输方换成赢方的 key 并提示；删与改同时，删赢。
- 墓碑长期保留（体量小），关机多久都能补删除。
- 订阅凭据不进快照。

## 密钥传输

B 生成一次性 X25519 公钥连同 `uid、keyRev` 发给 A；A 核对 keyRev 最新，从钥匙串读 key，ECDH + HKDF + AES-256-GCM 封好回给 B（附加数据 `uid|keyRev|A|B`），隧道外再加一层。B 内存解开 → 写钥匙串读回比对 → 一次 `writeRaw` 写供应商、账号、目录（`reconcileAgentAccounts`）→ 写 pauses → 空闲重启。任一步失败按原路撤回钥匙串，`provider-sync.json` 记 `{uid,state,reason,at}`（state：key-pending / keychain / config / in-use）；列表接口加 `sync`，Mac 行上「这台还没拿到密钥：原因 · 重试」，提醒一次。B 不再测 key（省一次计费）。日志只记 uid 前 8 位和错误码。

## 关机补同步

不建离线队列：开机后拉到对方状态，rev 与记录不同就拉快照合并；缺 key 的挂 `key-pending`，每拍重试。HLC 保证旧不盖新；只有 keyRev 更新才取 key；钥匙串 `-U` 可重写。

## 远端停用、删除遇到在用

本机立刻不再派新活给这个账号，已在跑的会话不打断；界面显示「待停用 / 待删除」，空闲后生效。

## 旧写法账号（帮手电脑的 mistral）

实际写法（已核对，未读 key）：`accounts.mistral = {kind:'api', agent:'codex', baseUrl:'https://api.mistral.ai/v1', apiKeyCommand:['/usr/bin/security','find-generic-password','-s','mistral-api','-w']}`，`agents.codex.accounts.mistral` 指向它；`agents.pi.accounts.mistral` 是 pi 自己的本机配置（local_only），key 不经 Heya。
- 只认字面为 `/usr/bin/security find-generic-password -s <svc> [-a <acct>] -w` 的命令，绝不执行别的命令；读旧 key 写进 `Heya API key/<id>` 并读回，账号名保留，旧钥匙串项不删；`baseUrl` 推地址（codex → responses）。
- 自动纳入，迁移前备份配置；对不上这种写法的标「这家要先在这台换一次密钥才能同步」。
- pi 条目不同步（key 在 pi 本机配置里），说明一句。

## 订阅「这台还没登录」

状态里加 `subscriptions:[{kind:'claude'|'chatgpt', account, label, signedIn}]`（来自 `accountsView`、`detectLocalClis`，不带凭据、路径）。Claude 按 kind 对，ChatGPT 按 label 对。`GET /api/ai/providers` 加 `elsewhere:[{computer,kind,label,here:'missing'|'signed-out'}]`，只放内存；对方数据过期就不给。本机不写订阅账号，只显示一行「Claude 订阅 · 在 <电脑名> 上登了，这台还没登录」，登录入口用现有的（Claude `aiClaudeLoginHow`，ChatGPT 已有账号 `confirmAccount(…"login")`、没有 `aiAddChatGPT`）。远端状态只是线索，以本机检测为准。

## 限制（要在界面和回报里照实说）

- 取 key 要两台同时在线：A 换完 key 就关机，B 要等 A 下次开机才能拿到新 key。
- 两台时钟差超过 60 秒验签失败，界面只显示「连不上」。
- ChatGPT 按 label 对账号，两台 label 相同但登的不是同一个号时会误判。

## 要改

后台新增 `src/providers/sync.ts`（合并、HLC、provider-sync.json）、`src/providers/key-seal.ts`；改 `service.ts`（增删改写同步记录、`applyRemote` 复用忙锁）、`src/computers/index.ts`/`directory.ts`/`types.ts`（状态字段、两条路由、rev 变了就拉）、`provider-routes.ts`（sync、elsewhere）、`setup/account.ts`（订阅摘要）、迁移（旧写法纳入）；文档 spec、app-api。Mac：`palapi/providers.go`、`appstate/providers.go`、`ui_ai_providers.go`（同步状态行、elsewhere 行）、`ui_ai_provider_detail.go`、文案。分工页不用改：进了本机目录「添加备用」自然能选。

## 测试

单元：合并（同时改、删改冲突、乱序、墓碑）；两个服务实例 + 内存钥匙串 + 假 peer 端到端（添加、换 key、停用、删除、一方离线再上线）；密钥封装（附加数据篡改、keyRev 过期 409）；公钥变化阻断；随机 key 全文搜 provider-sync.json、pal.db（含 outbox）、日志、接口返回、提醒；旧写法纳入（合格、不合格）。路由：未签名或吊销 401、非 peer 403、旧版对端 404 不报错。Mac `go test ./...` 加截图。两台真机：帮手电脑 mistral 纳入同步后主力 Mac 出现并在「添加备用」里跑一单 Codex；主力换 key、停用，帮手跟着变；帮手关机时主力删一家，开机补上；只在一台登 ChatGPT，另一台显示「这台还没登录」；每步用 `security find-generic-password -s "Heya API key" -a <id>`（不带 -w）确认条目。

## 评审修正（工作单 422）

- 同预设或同组规范化地址视为同一家，合并时按 uid 字典序对齐，账本保留旧 uid 别名；本机供应商 id、账号和钥匙串条目不因对齐被删除。迁移和旧钥匙串纳入共用此规则。删除后重新添加仍用新 uid。
- 只有 `remove` 明确记录的本机删除意图才能发布墓碑；配置还原导致缺失记为 `local-missing`，从对方补回。
- 启动迁移和纳入共用 10 秒预算，超时取消钥匙串命令；读记录、锁、备份等失败只记录脱敏阶段/原因，设置页可见，后台继续。同步账本读写用同一校验，未知扩展保留（凭据字段仍拒绝）。
- 状态读取复用 Store 与 rev 缓存，配置文件、pauses 或账本变化才重算；无变化不写账本。列表的账号引用检查共用 Store。
- 取密钥遇到本机正在修改返回 423；对端显示「对方忙，稍后自动重试」。远端停用时，取 key 或写配置失败撤回本次 pauses，正在使用待停用的门禁保留。
- 同步通知单独按供应商名字发，不套迁移失败文案；Mac 显示密钥替换和旧写法提示。吊销电脑恢复原来的 401。
