# `heya deploy` 设计骨架

> 状态：草案

## 0. 调研结论（设计依据）

- 上线目录和重启：`docs/agent-notes.md`「部署」节。`heya daemon restart --if-idle` 只往 `restart_requests` 插一行（`src/store/restart-requests.ts`），
  daemon 每 30 秒看一次，满足「启动满 15 分钟、没有消息在发、没有审批或提问在等」才统一重启（`src/daemon/restart-queue.ts`）。`--wait` 会一直等到
  `doneAt` 写上，最多 40 分钟。
- **已有自动请求**：`src/daemon/source-watch.ts` 每 5 分钟比较链接版本与运行提交，旧工作树比较 HEAD 的 `src/` 和 `package*.json`，有变化就自动记一条 `who='代码更新'` 的重启请求。所以 checkout 本身就会触发重启，deploy 再自己记一条，只是为了拿到请求 id 来 `--wait`。
- **daemon 没记它跑的是哪个提交**：`watchSource` 启动时读了 HEAD（`initial`），但没写进 metadata；`heya status --json` 只有 `startedAt`、`engine`（engine 是朋友版引擎的提交）。要核实「运行的提交 = 目标」，得先补这一项。
- 跨机通道：两个方向都靠 ssh。example-mac-a 用 `example-mac-b` 连过去（`update-local.sh` 的 `default_peers`，），example-mac-b 用 `example-mac-a`（`~/.ssh/config` 和 `~/.heya-peer/heal.json`）。
  已有的先例：`computers/heal.ts` 用 `ssh host 'sh -s ensure-all'` 把 `bin/launchd-safe` 从 stdin 送过去执行；`seats/remote.ts` 的说明写着「SSH is the authentication」。
  `heya computer …` 的 handoff 是在座位之间搬任务用的，不适合拿来执行运维步骤。
- Heya：`update-local.sh <ref>` 先在本机打包、换版，再通过 `update-peer.sh` 推到另一台。新版起不来会自动换回旧版。另一台连不上时退出码记 2，换失败退出码 3。核实方式是看 `heya.log` 里有没有带 `(<commit7>` 的 `msg=start`，并且之后出现 `connection state=在线`。脚本里已经用 `lockf` 串行。
- 手机：`autoresign.sh` 只看描述文件还剩多久到期（小于 48 小时才重签），**不认提交**。只有 `--force` 才会重装，而且装的是 `HEYA_IOS_APP_DIR` 当前检出的内容。
  装成功后会写 `installed-<设备哈希>`（内容是到期时间），日志写 `installed on <哈希>`。另外它自己有锁 `lock.d`。
- 测试：仓库里没有 CI（没有 `.github/workflows`）。「测过」目前没有任何机器可读的记录。
- 约束：heya 的 LaunchAgent 只能用 `bin/launchd-safe` 装卸（拦截 `launchd-reload`）。`restart --now` 被 `daemon-restart-now` 拦着。业务文件不超过 800 行。

## 1. 命令形态

```
heya deploy [<ref>] [--heya auto|always|skip] [--ios auto|always|skip] [--no-wait] [--now] [--allow-schema] [--dry-run]
heya deploy check [<ref>]          # 只跑上线门槛，写测过记录
heya deploy status [<id>] [--json] # 看进度/结果；也会重新读手机补装状态
heya deploy rollback [--to <commit>] [--allow-schema]  # 两台回到上一次成功的提交
```

- `<ref>` 默认是 `origin/main`。拿到部署锁**之后**才解析成完整 sha。这样排在后面的一单会自动带上更新的提交；两台已在目标且无需切换时直接返回「无事可做」。目标解析与此判断在申请共用测试位之前完成，门槛使用已解析的提交。
- 目标提交必须同时满足下面三条，不满足就拒绝，退出码 2：
  1. 是 `origin/main` 的祖先或就是它本身（`git merge-base --is-ancestor C origin/main`）；
  2. 是两台当前线上提交的后代，也就是只能快进（回退只走 `rollback`）；
  3. **测过**：heya.db 的 `deploy_checks` 里有 `commit=C AND ok=1` 的记录。没有就当场跑 `check`，失败就不上线。
- 「测过」的定义：按的门槛，在**干净的临时 worktree、检出正好是 C**、用**线上 node**（`/opt/homebrew/bin/node`）的条件下跑：
  `npm run typecheck`，加 `test/app-*.test.ts`、`test/daemon*.test.ts`；
  如果 `prev..C` 动了 `apps/desktop`，加跑 `go test./...`；动了 `src/agent/persona.ts`，加跑 `test/agent-seat-dispatch.test.ts`；
  再加上 `prev..C` 里改动文件对应的 `test/*.test.ts`（按文件名匹配，取不到就不加）。
  用 `scripts/test.mjs` 跑，nice 10，限并发。只认 sha，不认分支名，所以 rebase 以后必须重测。
- `--heya auto`：`prev..C` 动了 `apps/desktop/` 才换 Heya；`--ios auto` 同理看 `apps/ios/`。`always` 一定换，`skip` 一定不换。报告里会写「未变，仍是 xxx」。
- 默认会一直等到两台都重启完、核实通过才返回（相当于自带 `--wait`），过程中逐行打进度。`--no-wait` 提交完就返回 id。
  `--now` 是出事故时用的，走 `requestRestart(immediate)`，需要 `HEYA_LESSON_OK=daemon-restart-now`。遇到正在发送消息、待审批或待回答时登记空闲重启。
- 退出码为 0（全部成功）、1（失败且已回滚）、2（上线门槛拒绝）、3（部分成功或待生效）、4（其他执行错误或回滚失败）、5（发起端等待超时，部署仍在进行）。

## 2. 在哪台跑、怎么驱动另一台

- **编排器固定在 example-mac-a 上跑**，做成一个常驻但默认不运行的 LaunchAgent `ai.heya.deploy`（`RunAtLoad=false`、不设 KeepAlive，由 `heya launchd render` 生成，用 `launchd-safe ensure` 装）。
  理由：
  - 签名（Heya 的证书、xcodebuild）必须在图形会话里才行，ssh 进去不行。gui 域的 LaunchAgent 天然满足这个条件，**不再每次临时写一次性 plist 再 bootstrap/bootout**，去掉了 、 那一类事故的来源。
  - ledger 在 example-mac-a，部署记录也放这里。
  - 编排器不是 daemon 的子进程，重启 daemon 不会把它带走。
- 发起：`heya deploy` 可以在任一台、任一任务里敲。
  - 在 example-mac-a 上：`submitDeploy()` 插一行 `deploys(status='queued')`，然后 `launchctl kickstart gui/$UID/ai.heya.deploy`（kickstart 的是 deploy 这个 job，不是 daemon，不触发 `daemon-restart` 拦截），再轮询 `deploys` 打印进度。
  - 在 example-mac-b 上：`ssh -o BatchMode=yes example-mac-a '~/code/ai/heya-live/bin/heya deploy --submit-only --json …'`，拿到 id 后每 5 秒执行一次 `ssh example-mac-a heya deploy status <id> --json`。SSH 断线时继续查询，提交后总等待上限为 3 小时，超时返回 5，提示部署仍在进行，并给出按部署 id 查看状态的命令。
  - 哪台是编排机，由配置 `deploy.host`（example-mac-a 的 HEYA_HOME）决定，不靠猜主机名。
- 编排器操作 example-mac-b：`cat bin/deploy-release bin/deploy-host | ssh example-mac-b 'sh -s -- <args>'`。脚本内容从 stdin 送过去，和 heal 的做法一样，所以对方机器不用先装好新脚本，也不会出现「拿正在被换掉的代码来换代码」的问题。
  `bin/deploy-host` 是 POSIX sh，同一份脚本在 example-mac-a 本机也用，参数是 `--home ~/.heya-peer --label ai.heya.peer-daemon`。
- 编排器自己跑在 heya-live 上，而 checkout 会改掉它的源码。为此 `src/deploy/run.ts` **只用静态 import**，启动时就把所有依赖都加载完，禁止 `await import`（加一个测试扫描源码核对）。

## 3. 流程与每步核实

T0 = 编排器拿到锁的时间。以下每一步都把开始/结束写进 `deploy_steps`。

1. **预检（两台）**：
   - 读取链接、清单、daemon 和 launchd PID。深度检查账本版本，链接漂移或版本损坏时先自愈，后台提交偏离账本时记进报告。
   - 旧工作树迁移前仍检查占用，切换时检查未提交改动、Git 锁、合并和变基。
2. **门槛**：`deploy_checks` 有记录就跳过，没有就在 example-mac-a 从裸仓库开的临时 worktree 跑 `check`。
3. **换代码（两台并行）**：先在两台 stage，写清单并锁定版本目录，再原子切换 `heya-live` 链接，核对回执与清单。旧提交回滚可恢复原工作树。
4. **请求重启**：两台各跑一次 `heya daemon restart --if-idle`，在 example-mac-b 上带 `HEYA_HOME=~/.heya-peer`，`who='deploy#<id>'`。记下返回的 dueAt，然后 `--wait`。
   核实（两台都要过）：PID 与切换前不同、`status.commit == C`，且之后 90 秒内 PID 与提交保持稳定，进程存活。同提交仅允许一次有证据的账号变更重启，换 PID 后重计 90 秒。两次重启、提交变化或退出原因无法核实均判失败。暂时无法读取状态时重试。
   等待上限：dueAt 加 20 分钟。超时但 daemon 还健康地跑着旧代码（说明一直不空闲），记为 `restart=pending`，不回滚，退出码 3，报告写「已合入，下次统一重启时生效」，并列明跳过 Heya 和手机。后续部署或手动回滚会核对账本记录的待生效 checkout 和运行提交。
5. **Heya**（auto 判断需要换时）：编排器在 gui 域里直接跑 `HEYA_REPO=~/code/ai/heya-releases/repo.git apps/desktop/scripts/update-local.sh C`。
   核实：退出码，加上两台 `heya.log` 里 T0 之后有 `msg=start (C7` 的记录并且「在线」（example-mac-a 这台自己补查，peer 那台 `update-peer.sh` 已经查过）。Heya 版本记为 C7。
6. **手机**（auto 判断需要装时）：两台向各自的 `HEYA_IOS_STATE` 写 `target`（内容是 C），然后触发 gui 域里由 `HEYA_IOS_LABEL_PREFIX` 决定的 LaunchAgent，默认 `local.heya.ios-autoresign`。触发前用线上目录的 `install-autoresign.sh --print` 生成任务配置，按 `launchctl print` 里实际加载的脚本和环境判断，没装或不一样（比如还跑 heya-ios-main 里的旧脚本）就持续签锁 `lock.d` 经 `launchd-safe` 装上、换上，让任务总跑线上目录的脚本。等不到锁、装不上、被停用或触发失败时这一步报错写明原因，**不再从 ssh 直接跑续签脚本**：ssh 会话读不了登录钥匙串，签名报 errSecInternalComponent，而且只跑一次，手机后来连上也没人补装。报告记录触发方式。
   最多等 15 分钟，看每台手机的 `installed-commit-<哈希>` 是不是 C。没连上的手机记 `pending`，不算失败。
7. **收尾**：写 `deploys.status/finishedAt/summary`，打印报告，释放锁。

## 4. 失败回滚

- 触发条件：第 3 步任一台 checkout 或 `npm ci` 失败，或第 4 步任一台 daemon 没起来、起来就崩、或者 `commit != C`。发现后台失败后取消对另一台的重启等待，已发出的操作对账结束后开始回滚。
- 动作：**两台都回滚**（protocol 和功能门是成对演进的，`computers/compatibility.ts`，不能让一台新一台旧）。
  1. 按 PID 判断是否需要卸载后台，切回原提交。第 3 步跑过 `npm ci` 的，这里再跑一次。已卸载的后台按「启动迁移文件和报告」核对并按需恢复文件；
  2. 如果 daemon 不在跑：用 `launchd-safe ensure <label> <plist>` 拉起来（这时它本来就停着，算不上「打断」）；
  3. 如果已注册的 daemon 需要恢复，在本单的 `watchdog.pause.lock` 内校验暂停值，再用 `launchctl kickstart -k`；
  4. 已在运行原提交的 daemon 直接核实。此前待生效的主机若仍以原 PID 运行原提交，则保留待生效状态。需要恢复时核对 PID 变化、提交和 90 秒稳定性。回滚到未记录启动提交的旧版，用检出 HEAD 和新 PID 核实，报告注明依据。
- Heya：`update-local.sh` 自带回滚。daemon 回滚了就**跳过** Heya 和手机。Heya 换失败**不回滚** daemon，只报告（Heya 旧版对新 daemon 的兼容一向是按协议版本保证的）。
- 回滚本身也失败：发 `heya alert deploy.rollback-failed`，告警命令失败则发系统通知。报告最前面写人工处理步骤，退出码 4。

## 5. 重启协调

- 不另起一套机制，**只当 restart-queue 的一个普通请求方**。好处是和其它任务的合入合并成一次重启，不会再出现  那种重启过多的情况。
- source-watch 也会顺手记一条「代码更新」请求，两条会在同一次重启里一起结掉，不冲突。
- 15 分钟的间隔照样遵守：daemon 刚重启过的话，deploy 就老实等，进度里打印「最早 HH:MM 重启」。
- `heya status --json` 增加 `commit`（daemon 启动时的 HEAD）。restart-queue 在打 `restart: this start took in …` 日志时也带上 commit，方便事后对账。状态中的 `deployBoot` 记录启动 PID、提交和同提交启动序号。账号变更退出时记录退出码 75、原因和上一进程的 PID／序号。清理失败或超时会标记在退出记录中，此类重启不享有稳定期豁免。核验时忽略 PID 与当前进程不符的旧启动记录。锁变更也可能退出 75，仍按异常退出处理。

## 6. 手机补装（改 `autoresign.sh`）

- 新增状态文件 `target`（目标提交）和每台手机一份 `installed-commit-<哈希>`。
- 判断「该装」的条件从「快到期，或 FORCE」改成「快到期，或 FORCE，**或者 target 存在且不等于这台手机的 installed-commit**」。
- 构建前快检目标版本目录并克隆到 `$HEYA_IOS_STATE/build/<sha>`，写入部署算出的构建号和提交号。目标不可用时记 `release-missing`，到期设备沿用上一份可用的构建目录。
  装成功后写 `installed-commit`，日志改成 `installed on <哈希> commit <C7>`。
- 有了这些，每 30 分钟一次的定时任务就会**自动给之后才连上的手机补装目标提交**，不用再记得手动 `--force`。
  补装成功时调用 `heya alert ios.installed`（可选），`heya deploy status` 重新读两台的状态文件，并更新 `deploy_apps`。
- 并发：autoresign 自己的 `lock.d` 保证同一时间只跑一个。deploy 写 `target` 文件，必要时换装任务：先拿 `lock.d`（等正在跑的续签结束，最多 10 分钟，等不到就不换、报错），换装期间 RunAtLoad 起来的那次见锁即退，换完放锁再 kickstart。
- 续签任务跑线上目录 `heya-live` 的脚本，只在状态目录中的可写副本构建。以前任务指向 heya-ios-main 自己那份脚本，那份脚本停在旧提交，没有换版逻辑，写了 target 也不动。
- 结果记录：每次运行在读到 target 后写 `last-run`（`时间 读到的目标`），每台手机写 `result-<哈希>`（`时间|offline/tools/signing/build/install/installed|目标提交`）。构建输出里有明确的签名诊断（errSec…、Command CodeSign failed、No profiles for、Signing for 等）时记 signing，其余失败记 build；找不到 devicectl 记 tools，不再算离线。`heya deploy status` 只认目标提交一致的结果，再叠加任务没装、被停用、旧脚本、正在跑、还没有一轮读到这个目标、换版被跳过这些原因；状态带回主机当前目标 `phoneTarget`，查旧部署时写明已被新目标取代，不再从日志里猜，也不再一律写离线。原因表见 [deploy.md](../deploy.md#手机补装)。

## 7. 模块拆分

| 文件 | 内容（主要签名） |
| --- | --- |
| `src/deploy/cli.ts` | `runDeployCli(args: string[], env): Promise<number>`：解析参数，按情况分到 submit / status / check / rollback；不是编排机时走 ssh 转发 |
| `src/deploy/target.ts` | `resolveTarget(repo, ref): Promise<{commit; subject}>`；`assertDeployable(repo, prev: string[], c): Promise<void>`（祖先、快进）；`changedAreas(repo, prev, c): Promise<{lock; mac; ios; persona; files}>` |
| `src/deploy/check.ts` | `gatesFor(areas): string[][]`；`runCheck(commit, deps): Promise<CheckRow>`（临时 worktree、线上 node、`scripts/test.mjs`）；`isTested(db, commit): boolean` |
| `src/deploy/run.ts` | `runDeploy(id: number, deps: DeployDeps): Promise<DeployResult>`：编排的状态机，把每一步写进 `deploy_steps`；只用静态 import |
| `src/deploy/hosts.ts` | `type Host = {name; ssh?: string; home; label; live}`；`hostStep(h, op: 'preflight'\|'checkout'\|'restart'\|'rollback', args): Promise<StepOut>`（本机跑 sh，远端走 ssh `sh -s`）；`readDaemon(h): Promise<{pid; startedAt; commit}>` |
| `src/deploy/heya.ts` | `swapHeya(commit, since): Promise<{ok; on: string[]; missed: string[]; version}>` |
| `src/deploy/phones.ts` | `setIosTarget(h, commit)`；`kickIos(h)`；`phoneStatus(h, commit): Promise<{key; commit; at}[]>` |
| `src/deploy/lock.ts` | `withDeployLock<T>(home, waitMs, fn): Promise<T>`：用 `lockf` 或 `daemon/lock.ts` 那种内核锁，进程死了锁自动释放 |
| `src/deploy/report.ts` | `formatReport(d: DeployRecord): string`，`--json` 时原样输出 |
| `src/store/deploys.ts` | `ensureDeploys(db)`、`addDeploy`、`setStep`、`setHost`、`setApp`、`deploy(db,id)`、`lastGood(db, host)` |
| `bin/deploy-host` | POSIX sh：`preflight\|checkout <C>\|rollback <prev>\|daemon <home>`，结果按 `key=value` 一行一个输出 |
| 改：`src/daemon/source-watch.ts`、`index.ts`、`status.ts` | 启动时把 HEAD 写进 metadata `sourceCommit`，`status()` 返回 `commit` |
| 改：`src/daemon/launchd.ts` | 加 `ai.heya.deploy` 模板（gui 域，`heya deploy --run-queued`） |
| 改：`apps/ios/scripts/autoresign.sh` | 第 6 节的 target 支持 |
| 改：`src/agent/lessons.ts` | `live-checkout` 提示线上目录只读，由 `heya deploy` 更新 |
| 改：`docs/agent-notes.md`「部署」「App 与iOS」 | 换成一句「用 `heya deploy`」，并在对照表里加一行 |

## 8. 数据表（example-mac-a `~/.heya/heya.db`）

```sql
CREATE TABLE IF NOT EXISTS deploys (
  id INTEGER PRIMARY KEY, requestedAt INTEGER NOT NULL, requestedBy TEXT,   -- 任务会话 logical / '终端'
  origin TEXT NOT NULL,            -- 发起的机器
  ref TEXT NOT NULL, target TEXT,  -- 拿到锁后才填完整 sha
  subject TEXT, options TEXT NOT NULL,          -- JSON：heya/ios/now
  status TEXT NOT NULL,            -- queued|checking|running|done|partial|failed|rolledback|refused
  startedAt INTEGER, finishedAt INTEGER, error TEXT, summary TEXT);   -- summary：最终报告的 JSON
CREATE TABLE IF NOT EXISTS deploy_steps (deployId INTEGER, seq INTEGER, host TEXT, step TEXT,
  startedAt INTEGER, finishedAt INTEGER, ok INTEGER, detail TEXT, PRIMARY KEY(deployId, seq));
CREATE TABLE IF NOT EXISTS deploy_hosts (deployId INTEGER, host TEXT, prevCommit TEXT, npmCi INTEGER,
  restartRequestId INTEGER, dueAt INTEGER, daemonStartedAt TEXT, daemonCommit TEXT,
  status TEXT,                     -- done|pending|rolledback|failed
  PRIMARY KEY(deployId, host));
CREATE TABLE IF NOT EXISTS deploy_apps (deployId INTEGER, kind TEXT, host TEXT, device TEXT,  -- kind: heya|ios；device 只存哈希
  commit TEXT, status TEXT, at INTEGER, detail TEXT, PRIMARY KEY(deployId, kind, host, device));
CREATE TABLE IF NOT EXISTS deploy_checks (commit TEXT NOT NULL, gates TEXT NOT NULL, node TEXT NOT NULL,
  ok INTEGER NOT NULL, startedAt INTEGER, finishedAt INTEGER, log TEXT, PRIMARY KEY(commit, gates));
```

- 和 `restart_requests` 一样按需 `CREATE IF NOT EXISTS`，不搞迁移框架。只保留 90 天，但 `lastGood` 要用的最近一条成功记录永远保留。
- 完整日志放 `~/.heya/deploys/<id>.log`，权限 700。表里只存摘要。

## 9. 给老板的报告（示例）

```
上线  完成：d542502d Heya Mac 设置里的开关中文名改叫「灵动岛」
  门槛    typecheck + 主流程 + go test，14:02 通过（example-mac-a，node v24.22.2）
  example-mac-a  bb8325a2 → d542502d，14:21 重启（和 、 一起），npm ci 未跑
  example-user   bb8325a2 → d542502d，14:21 重启
  Heya    两台都换成 d542502（example-mac-a、example-mac-b）
  手机    2/3 已装：example-mac-a 两台 14:30；example-mac-b 那台没连上，接上同一 Wi-Fi 后会自动补装
```

## 10. 并发保护

- 一层：example-mac-a 上的内核锁 `~/.heya/deploy.lock`（`withDeployLock`），进程死了自动释放。第二个 deploy **排队等**（默认最多 45 分钟），拿到锁后重新解析 ref，已经在线上就直接返回。和 `heya_queue` 一个思路。
- 二层：`deploys` 里同一时间只能有一行 `status IN ('checking','running')`（`BEGIN IMMEDIATE` 检查）。编排器崩了留下的行，在下次拿到锁时标成 `failed`。
- 版本目录用只读权限和 `uchg` 防写入，预检用账本和清单定位及修复漂移。
- 另外两把现有的锁：Heya 换版本来就有 `update.lock`，手机有 `lock.d`，不重复造。

## 11. 测试计划（离线，`HEYA_HOME` 用临时目录）

- `test/deploy-target.test.ts`：在临时 git 仓库里造线性历史和分叉，覆盖：非祖先拒绝、非快进拒绝、`changedAreas` 判断（lock、mac、ios、persona）。
- `test/deploy-check.test.ts`：`gatesFor` 的组合；没测过的提交触发 check；提交 sha 不一样时不认旧记录。
- `test/deploy-run.test.ts`（核心）：把 `hostStep`、`readDaemon`、`swapHeya`、`phoneStatus`、时钟全部换成假的，跑这些场景：
  - 全部成功；
  - example-mac-b 的 daemon 起来就崩，两台都回滚；
  - `commit != C`，回滚；
  - 一直不空闲导致超时，记 `pending`，不回滚；
  - Heya 失败，退出码 3，不回滚；
  - 手机没连上，记 `pending`；
  - 预检发现 HEAD 被手动动过，拒绝。
- `test/deploy-lock.test.ts`：两个进程抢锁时第二个排队；持锁进程被 kill 后锁释放；遗留的 running 行被标成 failed。
- `test/store-deploys.test.ts`：建表、`lastGood`、清理时保留最近一条成功记录。
- `test/deploy-host.test.ts`：给 `bin/deploy-host` 配上假的 git、npm、heya（用 PATH 覆盖），检查输出的 key=value；`npm ci` 只在 lock 文件变了时才跑。
- `test/ios-autoresign-target.test.ts`：给 `autoresign.sh` 配上假的 xcrun、xcodebuild、xcodegen：target 不同就装、相同就跳过、没连上的不写 installed-commit、下一轮补装。
- `test/daemon-status.test.ts` 补一条：`commit` 字段存在。`test/agent-lessons.test.ts` 补 `live-checkout` 的「拦住/放过」一对用例，并把对照表补上一行。
- 一条静态检查：`src/deploy/run.ts` 及其依赖里不能有 `await import(`。
- 实机：先 `heya deploy --dry-run`（只做预检和计划，不动任何东西），再挑一个只改文档的提交跑一遍真的。

## 12. 最大的风险

1. **换代码的方式是在原地改正在跑的目录**（最大的风险，也是现在就有的问题）。checkout 完到重启之前那十几分钟里，daemon 里还活着的旧进程如果用 `await import` 懒加载模块，会读到新文件，新旧代码混在一起跑。`npm ci` 会先删掉 `node_modules`，这段时间里 daemon 加载依赖就会直接失败。
   本方案只做了缓解：lock 文件变了时尽快重启。根治需要换成「蓝绿」两个目录：`heya-live-a` 和 `heya-live-b`，launchd 的 plist 指向一个软链，切换就是改软链再重启。这次先不做，等确定。
2. **重启要等到空闲**：老板长时间有审批或提问挂着时，deploy 会卡在 pending，「一条命令完成」就打了折扣。报告必须把这种情况写清楚，不能把它报成失败。
3. **ssh 和 gui 域的前提**：example-mac-a 没有图形登录（重启后还没登录）时，gui 域不存在，Heya 换不了、手机装不上。example-mac-b 合盖或断网时 ssh 不通，第 3 步就进行不下去。这时会整单拒绝，不会只换一台。
4. 「测过」只覆盖确定的那几项门槛，靠的是在部署机上当场跑。主流程没覆盖到的行为，回滚只能看 daemon 能不能起来，发现不了业务上的问题。

---

## 定稿说明（，2026-11-27）

两份骨架对比（design-twice）：本文前 7 节以 Claude 骨架为底；Codex 骨架（原文存 aiw run 20261127-093208…/deliver/deploy-design-codex.md）更周全也更重。取舍如下，冲突处以本节为准。

### 从 Codex 骨架补入（第一期就做）

1. **后台冻结自己跑的提交**：daemon 启动时把 HEAD 的完整 sha 读一次存进内存和 `heya status --json` 的 `commit`，之后不再读目录的 HEAD（目录会被换掉，不能拿当前 HEAD 冒充进程的提交）。核实「新启动 + commit == 目标」两条都要满足。
2. **update-local.sh 传完整 sha、显式 HEYA_REPO**：现脚本会截短 ref、默认用本地 main。deploy 调用时传完整 sha 和 `HEYA_REPO=~/code/ai/heya-releases/repo.git`，脚本里对完整 sha 不再改写。
3. **和自愈守护配合**：切换前写 `HEYA_HOME/watchdog.pause`（Unix 过期秒数，默认 20 分钟），只由持有部署锁的编排器续期和删除；正常结束或回滚后删除；崩溃靠过期。部署开始时发现已有未过期的暂停（别人在维护）或备机标记，拒绝部署。部署操作更新暂停文件时持有同目录的 `watchdog.pause.lock`，本机 watchdog 和 `launchd-safe` 用同一把锁串行恢复。部署回滚确需恢复未注册的 daemon 时，`launchd-safe ensure` 在持锁后核对本单记下的暂停值。
4. **数据兼容闸门**：`prev..C` 改动了数据库结构（src 下的 DDL 或迁移相关改动）时，自动上线先用线上 heya.db 的一致性备份在临时目录初始化新旧版本的存储，先迁移，再核对新旧存储能读以及 SQLite 完整性。副本演练初始化 Store，覆盖其构造时调用的各模块迁移。报告会标明独立 cutover 仍超出副本演练的覆盖范围。先复用与目标锁文件匹配的已装依赖，否则从本机缓存离线安装。检测到删表、删列或表重命名时，预演与正式部署都报告具体 DDL。人工确认后可用 `--allow-schema` 放行结构差异，新旧存储仍须通过副本验证。人工回滚对反向差异里的不可逆 DDL 仅作报告提示，仍执行副本演练。自动回滚恢复该单的代码，保留当前配置与数据库，并按旧版读取结果选择需要恢复的供应商文件。人工回滚用当前数据演练目标版本的读取，遇到不兼容时需人工选择数据恢复方案。
   主机用一次 SQLite 备份步骤读取一致的快照，再用 gzip 压缩并报出传输大小。备份和压缩共用主机准备时限，收到大小后客户端开始单独计算传输时限。主机收到 SIGTERM 时停止准备并清理临时目录。客户端按链路实测速率预留余量并记录接收字节数，校验传输长度后在私有临时目录解压。快照和迁移文件传输失败只记录主机、步骤、退出码、接收字节数和固定诊断。
5. **远端入口收窄**：`bin/deploy-host` 只接受固定的几个子命令（preflight / checkout / restart / status / rollback / ios-target / relay-reload）和参数白名单，不执行任意命令；SSH 断线后按部署 id 读日志，对端操作仍持锁时继续轮询，拿到回执、确认锁已释放但结果未知或超时后结束对账。连续约 30 秒确认锁空闲且没有记录时按操作未执行处理。
6. **结果报告**：逐台列 daemon commit、startedAt、是否稳定 90 秒；relay 单列，按运行 PID 对账代码闭包指纹，等待后台自行换版和指纹写入，仍是旧指纹时在部署暂停锁内复查后重启并复验；Heya 版本；每台手机「已装 C7 / 待补装（原因：离线、锁屏、签名失败）」。退出码见第 1 节。

### 第二期（第一期稳定后再做）

- **A/B 上线槽 + 原子软链**（两份都认定原地换代码会让新旧代码混跑、`npm ci` 期间依赖缺失）：`~/code/ai/heya-live-a|b` + 软链 `heya-live`，在非活动槽检出和 `npm ci` 并验证，切换时 rename 软链再走空闲重启；回滚只改软链。需要逐台改 LaunchAgent 入口到固定启动器，单独一次维护窗口。
- **iOS 每个提交唯一构建号 + 设备回读核实**（现 project.yml 构建号固定为 1；`devicectl` 能否读回构建号待真机核实）。

### 不采用

- Codex 提出的独立 deploy.sqlite 账本、跨机 fencing epoch：两台、单编排机的规模下用 example-mac-a 的 heya.db + 内核锁足够，先不引入。


## 启动迁移文件和报告

每台主机切换代码前在自己的 `$HEYA_HOME/deploy-host/<部署编号>-files/` 保存下列文件并记录哪些文件原先缺失。快照不进日志。部署成功后删除该单快照。其余结果保留本单快照，再按编号从新到旧补足三份。快照清理失败单独报告，不影响部署结果。

自动回滚时，若 HEAD 已是原提交或仍是原 PID，只处理代码和依赖。其余情况先卸载后台，再切回旧版代码，使用当前文件和数据库一致性副本运行旧版读取器。对于旧版读不懂的供应商迁移记录或同步记录，用该单快照替代或移除，再验证并写回相应文件。保留当前 `config.json` 和数据库中的账号选择，避免两者错配。旧版副本演练失败时先切回新版代码及依赖，再尝试重新注册后台，并报告需人工处理。演练通过但写回失败时尝试重新注册后台，并报告需人工核对。成功回滚报告逐台列出演练读取的文件。钥匙串不回滚。

| 文件 | 启动写入点 |
| --- | --- |
| `config.json` | 供应商及账号绑定迁移、Agent 名录切换及恢复 |
| `provider-sync.json` | 供应商同步记录规范化和身份升级 |
| `provider-migration.json` | 供应商迁移失败及清理记录 |
| `provider-identity-cleanup.json` | 供应商身份合并后的待清理记录 |
| `agent-tools.json`、`runtime/aiw-seats.json` | Agent 名录切换及派活表更新 |
| `backup/config.agents-last-good.json` | 启动写入且供后续启动恢复名录 |

供应商、配置、账号或名录迁移相关模块有变时，编排器还会在私有临时目录上运行目标提交的配置读取器、供应商迁移记录及同步记录格式转换、旧账号纳入和身份迁移，再用旧提交的读取器尝试打开。旧版无法读取时，需人工确认并使用 `--allow-schema` 才能继续正向部署。演练只使用本机副本与离线钥匙串替身，覆盖磁盘格式读取和同步记录构造时的规范化。独立名录 cutover、钥匙串实写和跨机同步仍需单独验收。

测试门槛失败时，`deploy_checks.detail` 保存有限长度的脱敏输出、失败用例名及可取得的断言。最终报告也显示失败用例。Heya 的换版前提交取自各主机的最近启动日志，换版后沿用原有在线校验。失败时重新读取各机现场版本。
