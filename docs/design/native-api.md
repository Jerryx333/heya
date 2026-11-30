# 原生 Anthropic API 执行（ 设计， 实现待评审）

## 范围与底子
两台电脑的聊天与新任务直接调用 Anthropic API，不启动 Claude Code/Codex。保留旧 CLI。读写文件、命令、现有权限审批、停止与恢复、用量均须验收；真实任务通过后才切默认。无 iOS 改动。

两份独立设计：A 把工具循环状态放入 heya.db；B 复用 pi-durable，以 agent-api.db 存执行历史，heya.db 仍唯一承载任务、请求、审批、报告和用量。主设计初评 A 26/B 22；第三家评委 A 25/B 27，指出手写恢复机制的风险更大。选择 B，吸收 A 的未知副作用强制暂停、明确禁用透明重试，不拼接两套执行循环。

## 已核实依据
- src/core/index.ts:40、:162、:178：现 Core 只路由 root/Discord，不能原样承接 task:N。
- src/core/model.ts:140：有 Anthropic provider；默认包装会重试，原生入口须单次调用并显式 maxRetries=0。
- src/agent/hook-server.ts:535：完整权限流程包含派单、隐私、锁定、跨机规则和审批，必须共用，不能仅复用 core/tools.ts 的 danger 审批。
- pi-durable dist/harness/types.d.ts:77：Conversation.abort 可取消并等待空闲；submissions.js:118 按 conversationId/requestId 去重；tool.js:70-86 不重放中断的 unsafe 工具。实现前还需离线故障注入，源码核实不等于行为验收。
- pi-ai dist/api/anthropic-messages.js:767、:840：订阅令牌会触发 CLI 身份。原生入口拒收这种令牌，不能删身份标识绕限制。

## 接口和模块（设计骨架）
```ts
type NativeSeat = { adapter: 'native-api'; account: string; model: string };
type NativeAccount = { kind: 'native-api'; protocol: 'anthropic-messages'; baseUrl: string; apiKeyCommand: string[] };
type TurnBatch = { logical: string; batchId: string; requestIds: string[]; prompt: string };
interface NativeRuntime {
  ensure(logical: string): Promise<{ sessionRow: number }>;
  send(batch: TurnBatch): Promise<{ submissionId: string }>;
  stop(logical: string, batchId: string): Promise<void>;
  reconcile(): Promise<void>;
  recover(): Promise<void>;
}
type NativeOutcome = 'not_run' | 'started' | 'done' | 'unknown';
interface NativeGate {
  authorize(call: { sessionRow: number; epoch: number; callId: string; name: string; args: unknown }, signal: AbortSignal): Promise<'allow'|'deny'>;
}
// 调用示例：send -> 模型提工具 -> 共用Gate -> 审批 -> started提交 -> 执行 -> 对账报告
// stop -> 先持久化停止纪元，再abort；recover -> 先对账及封锁unknown，再resume。
```
- src/core/native/：provider、Harness、工具定义、执行历史读取；仅此边界导入 earendil。
- src/agent/native/：请求/会话映射、审批关联、报告/用量对账、停止与恢复。
- 共用权限入口从 hook-server 提取；旧 CLI 行为不变。不把带副作用的审批处理伪称纯函数。
- src/store/native-usage.ts、native-state.ts：应用侧映射、用量和未知状态。旧任务表不另造。
- router 显式按 adapter 分流，原生路径不得进入 herdr/session.ensure；缺账号或工具失败明确显示，不回落 CLI。

## 持久化与硬限制
agent-api.db 持有模型/工具执行记录，只有持 daemon.lock 的运行时打开。heya.db 也会被设置 CLI 写，所有并发变更须事务、唯一键、纪元条件更新，不能假设只有一个写者。
提交：heya.db queued→sending（稳定batchId）→durable.submit(batchId)→heya.db sent。恢复按同一编号查submission，不新造编号。输出、请求完成和用量入库在heya.db同事务，来源键唯一。
危险工具先检查取消/纪元、消费摘要绑定审批、再次检查、提交started、执行。Read才可safe replay；Write/Edit/Bash一律unsafe。写文件先比较预期内容摘要，再临时文件替换；限制输出、cwd与进程组生命周期，工具子进程不继承API密钥。
**unknown硬阻断**：启动时先扫描历史中的未确定unsafe调用，在应用侧持久化阻断；未解除前不resume该会话，不继续模型轮次，不接受新callId重试副作用。可只读核实，但只有用户针对该未知步骤明确确认处理方式后才能解除；普通“继续”不能自动解除。
审批已消费而started未提交时崩溃，只能拒绝并重新审批；执行成功而结果未提交时为unknown。不承诺外部副作用恰好一次。请求发出后断线可能已计费，标用量未知，不当0，不透明自动重试。
流式显示仅暂态，终态报告幂等。费用未知显示未知，不使用provider的零价格冒充免费。

## 两台、备份与回退
两台各解析本地密码库/钥匙串引用，不复制密钥或订阅令牌。新任务可交给已登记同名原生入口且本地凭据可用的电脑。既有原生会话第一版不自动跨机迁移历史；在另一台可新建，明确显示不支持迁移，不静默丢上下文。
备份扩展 src/backup/index.ts 的数据库清单，带上agent-api.db；恢复先核对全部库，再对账后resume。上线仅更新daemon，不新增端口或常驻模型服务。
回退先停止原生任务并保存历史，再移除原生配置，最后回退代码；旧程序不认识新adapter，不能倒序操作。保留历史供恢复，不删数据库。

## 实现门禁
1. 离线捕获Messages请求：无CLI身份/订阅令牌；密钥不入日志、配置、工具环境。原生整轮启动CLI次数为0。
2. 两台各跑真实Heya多轮、文件读写、命令、批准/拒绝/过期、停止/继续、用量；最后才切默认。
3. 故障注入提交前后、审批消费前后、started前后、结果与报告提交前后；计数文件不得重复副作用，unknown阻断不可被模型换callId绕过。
4. CLI录制回放、原守卫、跨机、配置与备份相关回归通过。禁止全量测试，相关测试单并发。
5. Heya中聊天和新任务可选API；已有CLI任务切换需明确新会话交接，终端按钮按能力处理。具体界面改点实现时先核对功能地图。

## 当前实现与验收边界

已在隔离分支实现 `native-api` 账号、座位、聊天与任务路由；没有修改生产配置或默认入口。`src/core/native/` 是 pi-durable 唯一新增导入边界，`src/agent/native/` 把应用请求接到持久执行器，原有 CLI 保留。上面的跨机新建目标尚未完成：本阶段原生任务固定在本机，另一台需自己新建；不发送给旧接收端，不宣称已经支持原生跨机派活。

- 工具复用 `AgentHookServer.authorizeNative` 的完整鉴权、锁定、隐私、派单和审批流程。内部命令通过原有 hook socket，令牌只进工具环境，不进模型上下文；API 密钥不进工具进程。
- 开始模型调用前也核对来源准入与暂停；原生入口本阶段不接锁定任务，不允许把锁定任务切到原生。此限制与现有 `lockedSeatRefusal` 保持一致，不能只在工具执行时才检查。
- pi-durable 的 hook 异常会被吞掉，故 `beforeRequest` 先持久化 blocked，实际 provider 再作硬检查；同一回复中工具结果 unknown 时立即阻断后续工具。provider、SDK、durable 三层均关闭自动重试。
- Write/Edit/Bash 先记 started，只有 durable 已提交结果才能改 done。稳定 batchId 去重；已确认跳过的同名同参数操作，换 callId 也不能重做。恢复审批展示脱敏操作摘要，绑定会话、停止纪元和本次老板消息；拒绝或过期结束本轮且保持暂停。
- Bash 的独立监护进程通过 IPC 发现 daemon 退出，停止整组命令；已做 SIGKILL 故障注入。它不是操作系统沙箱，不能保证主动脱离进程组的程序或监护进程自身被 SIGKILL 时仍可终止全部后代，不承诺外部副作用恰好一次。
- Read 支持 UTF-8 文本和 PNG/JPEG/GIF/WebP；Write/Edit 要预期摘要并再次检查，使用临时文件、fsync、原子替换。对不遵守协调约定的外部写者，现有文件最终检查与 rename 之间仍非操作系统级 compare-and-swap。
- 应用库保存脱敏 `native_entries`，用于 task/search/show/trace 和失败交接的原文兜底；不伪造 CLI transcript。实际 token 按会话累积，未确认的用量显示未知；provider 的零定价不当作免费。Mac 原生任务不显示终端按钮。
- 在线备份先复制 heya.db，再复制 agent-api.db；两库不是同一时点快照。因此仅在备份副本中把所有原生会话设 blocked、started 设 unknown，恢复后必须先由老板核实，不能自动执行。运行中的会话不暂停。缺失 agent-api.db 时拒绝生成空替代库，旧迁移导出明确拒绝原生历史。
- 带原生执行历史的任务，即使随后选 CLI，也禁止迁移；远端托管任务禁止切原生，接收端拒绝不支持的 kind，CLI 会话管理器再次拒绝原生 kind，防止静默回落。

离线入口：`test/native-api.test.ts`（路由、多轮、审批、停止、恢复和崩溃）、`test/native-transport.test.ts`（实际 Messages 格式、身份、图片、脱敏与零重试）、`test/native-integration.test.ts`（内部命令、在线备份恢复）。相关旧会话、跨机、配置、备份、用量与录制回放也需通过。测试单并发，不跑全量。

`scripts/native-api-smoke.ts` 在临时 HEYA_HOME 内走真实路由和官方接口，验证聊天多轮、文件、命令与用量，密钥只由密码库运行时注入。真实接口、两台真实 Heya 操作、独立评审仍是交付门禁，尚未确认通过。长上下文自动压缩、原生跨机新建与迁移、工具中间文本实时流式显示不在当前实现中；超过上下文或接口失败必须明确结束，不能透明重试。独立评审通过并经用户确认后才合入上线，真实两台验收通过后才改默认。

### 2026-11-13 主体复测

三组原生离线测试通过，覆盖路由、多轮、停止恢复、审批、脱敏、传输身份和在线备份；类型检查通过。真实验收在凭据预检停止：已注入的候选凭据被分类为 `unrecognized`，不符合当前原生入口的官方 API 密钥格式，HTTP 请求次数为零。因此未验证真实模型、多轮文件命令和实际用量，也不能据此认定服务端鉴权失败或接口不可用。需要提供适用的官方 API 密钥条目后再继续；生产配置和默认入口未变。

验收脚本现在先检查凭据类型，失败只输出固定分类和请求次数；进入执行后只报告阶段、请求状态、会话绑定、阻断状态及调用次数，不输出凭据、模型原文或完整异常。缺失、订阅令牌和未知格式已用假数据验证为零请求拒绝。`modelRequests` 是本地请求账本数量，`httpAttempts` 才是 fetch 调用次数，`lastHttpStatus` 只代表最后一次收到的响应；`conversationBound` 不代表准备流程已全部完成。

### 2026-11-14 接着做

- 真实验收卡住的原因查清了：密钥预检写成「必须以 `sk-ant-api` 开头」，而老板这把官方密钥是 `sk-ant-` 开头的另一种前缀，被白名单误拦，一个请求都没发。改成只拒绝底层库会当成订阅令牌的那一类（含 `sk-ant-oat`，和 pi-ai 的 `isOAuthToken` 同一个判断），地址仍由配置校验钉死在官方地址。改完后 `scripts/native-api-smoke.ts` 在临时目录里用官方密钥跑通：两轮对话记得上文，Write、Read、Bash 各执行一次，用量有记录，HTTP 200，没有启动 CLI。
- 实现搬到了最新 main 上。main 这期间上了 Agent 目录（`agents` + `agent_choice`），Heya 里选 Agent 的列表从目录来，所以直连要进目录才选得到：`runner: 'native-api'`，规则见 `docs/spec/agent.md`「原生 Anthropic API」一节。离线入口加 `test/agents-native.test.ts`（加账号、进目录、能当主聊天和负责人、不能派单、aiw 表里没有它）。
- main 已删掉任务自动搬家，原实现里「原生任务不自动搬」的那处检查随之去掉；用户点名搬（`Mover.move`）和跨机转发（`Handoff.forward`）两处的拦截还在。
- 仍然没做、上线后要知道的：长上下文不自动压缩（任务聊到上限会明确报错结束，主聊天靠原有的换会话交接）；工具执行过程只有步骤提示，回复整段出，不逐字流式；原生任务固定在开它的那台电脑；Heya 账号页里还不能直接加直连账号，先用命令加。
- 三个会让真实任务半路失败的上限放宽了：模型每次回复的总时限从聊天用的 60 秒改成直连自己的 10 分钟（`protectedStreams` 的 `limitMs`，仍是一次尝试、不重试）；每次回复的输出上限从 8192 改成 64000（思考始终开启、和正文共用这个额度，请求是流式的）；Bash 单条命令最长可到 10 分钟（默认仍是 2 分钟，超时照旧算结果未知并暂停）。
- 主聊天选了直连时，插件里的一次性 AI 调用（English 打字练习的填词这类）暂时不可用，会明确报不可用，不去启动别的工具。要用就得给它接一条直连的单次调用，另做。
