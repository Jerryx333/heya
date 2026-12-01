# 线上目录：只读版本目录 + 符号链接

> 2026-11-28 · 状态：已实现，待评审上线；合入和上线前问老板。确认验收标准和取舍（不换系统用户）。
> 设计比较：设计 A（Claude）做底子，设计 B（DeepSeek V4.1）补了三处，评委座位不可用（见末节）。

## 为什么

当部署目录可被直接写入时，进程启动版本可能与部署账本不一致。预检拒绝这种状态，版本目录和稳定链接用来约束切换。

## 验收

1. 改不动：任务里对线上代码 git 合并或切换、sed -i、cp 覆盖、脚本写文件、npm install，全部「无权限」失败；拦截规则全关也一样。
2. 换版只换链接：上线、回滚各一次，都只是把 heya-live 原子地指到另一个已装好的只读版本目录；后台、钩子、launchd、换 Heya、装手机照常；上线状态显示当前版本和清单是否完好。
3. 被动过能自愈：链接被拨走，或者解除只读后改了版本目录里的一个文件，下次上线预检自动拨回或重装账本记录的版本，报告写明，然后继续上线。
4. heya-ios-main 只由上线和续签写，任务改它同样失败；续签照常按目标提交构建、装手机。
5. 两台迁移都走正式上线、可回滚；后台只经历一次正常的空闲重启；旧版本只留 5 个。

取舍：不换系统用户。同一用户可以先 `chflags nouchg` 再写，这一点由上线时按清单校验、自动修复兜底。

## 布局

```
~/code/ai/heya-releases/
  repo.git/                    裸仓库，只有 deploy-host 会 fetch。refspec 是 +refs/heads/*:refs/remotes/origin/*，
                               保证 origin/main 能解析（resolveTarget、update-local.sh 都用它）
  <sha>/                       只读（chmod -R a-w）且不可改（chflags -R uchg）；含.heya-release.json 和 node_modules
  .staging.XXXX/               导出中，从不被链接；下次 stage 时清掉超过 1 小时的
  .quarantine/<时间>-<sha>/    清单对不上的目录挪到这里留证据，7 天后由 prune 清理
  .lock                        lockf 互斥锁：stage/switch/heal/prune/ios-prepare 串行
~/code/ai/heya-live      -> heya-releases/<sha>             相对链接，只由 switch/heal 换
~/code/ai/heya-ios-main  -> heya-releases/<ios 目标 sha>     只由 ios-target 换
~/code/ai/heya-live.legacy/                                 迁移时把原 git worktree 挪到这里，回滚到迁移前的提交时用
$HEYA_IOS_STATE/build/<sha>/                                续签的可写构建目录，只留最近 2 个
```

换链接：先 `ln -s heya-releases/<sha> heya-live.new.$$`，再用 `rename(2)` 覆盖 heya-live（内嵌 node `fs.renameSync`，不用 `mv`，因为对指向目录的链接 `mv` 会把文件挪进目录里）。任何时刻 heya-live 要么指向旧版本、要么指向新版本。

## 清单 `.heya-release.json`

```json
{ "version": 1, "commit": "<40位>", "createdAt": "…", "node": "v24.22.2",
  "digest": "sha256:…", "files": 23456, "liveLink": "/Users/<用户>/code/ai/heya-live" }
```

- `digest`：对版本目录里除清单自身以外的所有文件和链接（含 node_modules），按路径排序、拼成 `"<mode> <size> <sha256> <path>\n"` 后取 sha256。
- 账本也存同一个 digest（独立表 `deploy_releases.releaseDigest`）。有人改了文件再重算清单，也会被账本那份抓到。从账本提交重新装出的版本 digest 可能不同（`npm ci` 不保证逐字节一致），这时信任重装结果，把新 digest 记进账本。
- 两种校验（借鉴设计 B）：
  - **快速**：查清单 commit 等于目录名、全部文件只读且带 uchg 标记、清单的 digest 等于账本里的。`heya deploy status` 和后台自检用这种。
  - **深度**：逐个文件重算 digest，约读 200MB，几秒钟。`preflight` 对账本版本做这种。
- 校验代码以内嵌 node 脚本的形式写在 `bin/deploy-host` 里，用 `/opt/homebrew/bin/node` 跑，不加载被校验版本里的代码。

## 真相与自愈

真相是账本：本机最近一次成功（或自愈成功）那单的目标（`lastGood()` 取 `deploys.target`，回滚或自愈那单取 `prevCommit`）和 `deploy_releases.releaseDigest`。事实是 heya-live 链接实际指向哪里，加上那个目录的清单。

`src/deploy/drift.ts` 的 `diagnose()` 是纯函数，输入账本、预检看到的 `ReleaseState` 和后台的 `commit`，输出要修的项：

| 情形 | 处理 | 报告 |
| --- | --- | --- |
| `link`：链接指向别的版本或不存在 | heal：链接拨回账本版本（账本版本目录缺失或损坏时先重新 stage） | 「example-mac-a 链接指向 X（账本 L），已拨回」 |
| `damaged`：账本版本目录校验不过 | heal：坏目录挪进.quarantine，重新 stage 同一提交，再换链接 | 「L 的文件 src/… 被改，已重装」 |
| `unrecorded-daemon`：后台在跑账本没记的提交 C | 不改后台，只记录；以账本 L 作为 prev 继续上线到 T，重启后自然换成 T；如果 T==C 且后台已经是 C，视为已在目标，核实通过 | 「后台在跑 C（账本 L），本次重启后换成 T」 |
| `no-ledger`：本机没有账本记录 | 用链接或 HEAD 指向的提交（迁移前就是 worktree 的 HEAD）作基线，要求后台的 commit 与之相同；不同时以后台 commit 为基线（前提是能 stage），记 `adopted` | 「首次登记基线 X」 |
| `legacy`：heya-live 还是真目录（迁移前） | 不算漂移，按旧方式比较 HEAD；HEAD 和账本不符时按 `link` 那一行处理：在 worktree 里 `git checkout --detach L`（这一段沿用现有 clean 检查） | 同上 |

只有两种情况会 `Refused`：账本版本在 repo.git 里也取不到；heal 自己失败。 那类「账本落后于后台」以后由 `unrecorded-daemon` 加上「以账本为 prev 照常上线」自动处理，不再需要人工补记。

## 主机侧操作（`bin/deploy-host`，POSIX sh，经 stdin 送到对端）

| 操作 | 作用 | 可重跑性 |
| --- | --- | --- |
| `preflight` | 输出 `release= legacy= intact= problems= head=`（head 等于 release，兼容旧字段）、daemon 状态、relay、heya；不再查 git status | 只读 |
| `stage <id> <sha>` | fetch repo.git → `git archive <sha> \| tar -x` 到.staging → node_modules（lock 未变时先用 `cp -c` 做 APFS 克隆拿上一版的，再 `npm ci` 校验）→ 写清单 → chmod/chflags → rename 成 `<sha>` | 已存在且深度校验通过就直接成功；残缺的挪进.quarantine 后重做 |
| `switch <id> <from> <to>` | 原子换链接；heya-live 是真目录、而目标支持版本目录时做迁移；目标不支持时走 legacy 回退 | 链接已经指向 to 就直接成功 |
| `heal <id> <ledger>` | 见上表；输出 `healed=` 一行说明 | 可重跑 |
| `ios-target <id> <sha>` | 原有逻辑不变，另外换 heya-ios-main 链接（目标版本目录由 stage 保证存在） | 同现有 |
| `prune <id> <protect...>` | 保留：链接目标、账本 prev/target、后台在跑的提交、iOS 目标、lsof 查到有进程 cwd 或打开文件在里面的版本；链接目标之外按时间只留 5 个旧版本（受保护的也算在 5 个里）；删时先把目录改名成 `.trash.<sha>.<pid>` 挪出版本命名空间，再解锁删除，中途崩溃的残件下次清掉 | 可重跑 |
| `rollback` | 等同于 `switch <id> <当前> <prev>`，加上现有的启动迁移文件恢复 | 同现有 journal |

原有 journal（`$HEYA_HOME/deploy-host/<id>-<step>.{log,done,failed}`）和 `operations.lock` 照旧，崩溃恢复靠它，不另建意图表（设计 B 的 `deploy_intents` 不采用，journal 已经覆盖）。

**支持标记**：目标提交的树里有 `src/release.ts`（用 `git -C repo.git cat-file -e <sha>:src/release.ts` 判断，做法同现有的 sourceCommit grep），才走版本目录。否则 switch 走 legacy：删链接 → `mv heya-live.legacy heya-live` → `git checkout --detach <sha>` → 必要时 `npm ci`。这样回滚到迁移前的提交也能走正常的 rollback。

## TypeScript 侧

- 新增 `src/release.ts`：唯一知道版本目录、清单和稳定路径的模块（签名见文件）。后台、钩子、launchd 渲染、编排器都只问它。
- 新增 `src/deploy/drift.ts`：`diagnose()`（纯函数）和 `heal()`。
- `src/deploy/hosts.ts`：用 `releaseRepo()`（repo.git）取代 `liveRepo()`；Operation 加 `stage`、`switch`、`heal`、`prune`；新增 `releaseFrom(out)`。
- `src/deploy/run.ts`：预检 → diagnose → heal → 解析目标 → 门槛 → 两台 stage → 两台 switch → 重启核实 → Heya → 手机 → prune。`preflight()` 不再因为 head 不符而 Refused。
- `src/deploy/check.ts`：门槛的临时 worktree 从 repo.git 开，node_modules 复用当前版本目录里的。
- `src/deploy/heya.ts`：`HEYA_REPO=repo.git`（`update-local.sh` 只用 `fetch`、`rev-parse`、`worktree add/remove`，裸仓库都支持，origin/main 由 refspec 保证）。
- `src/store/deploys.ts`：新表 `deploy_releases(deployId, host, release, releaseDigest, healed, adopted)`，`deploy_hosts` 结构不动。回滚到迁移前的旧编排器还按位置往 `deploy_hosts` 写 9 个值，加列会让它写不进去（评审发现）。
- `src/deploy/report.ts`、`cli.ts`：status 显示「当前版本 <sha7>，清单完好/不符：…」，以及自愈记录。
- `src/daemon/source-watch.ts`：`captureSourceCommit` 改用 `runningCommit()`。在版本目录里运行时不跑 git 轮询，改成每 5 分钟比较 `linkedCommit()` 和自己的提交，不一样就记一条「代码更新」空闲重启（兜底，正常上线会自己请求重启）。从迁移前的旧工作树起的后台，发现 heya-live 已经变成版本链接时也记一次，保证迁移后一定换到版本目录里跑。
- `src/daemon/checkout.ts`：`renderCheckout()` 没给 cwd 时返回 `stableRoot()`；cwd 是版本目录或 heya-live 链接时也认作源码目录（返回逻辑路径）。`checkoutProblems()` 在版本目录里只做快速校验的「只读 + uchg」两项。
- `src/daemon/launchd.ts`、`src/agent/hook-cli.ts`（LIVE_ROOT）、`src/agent/owned-steps.ts`、`src/agent/task-paragraphs.ts`（任务提示里的 heya 路径）、`src/daemon/agy.ts` 和 `src/daemon/index.ts`（会话钩子、账户、工作树保护用的仓库根）、`src/agent/remote-relay.ts`：路径一律经 `stableRoot()`，绝不写 `heya-releases/<sha>`。plist 照旧是 `<heya-live>/src/cli.ts`，另外在 EnvironmentVariables 里加 `NODE_COMPILE_CACHE`（借鉴设计 B）。
- `bin/heya`、`bin/heya-hook`：目录里有 `.heya-release.json` 时，`cache=$HOME/Library/Caches/heya/node-compile-cache`。
- `src/agent/lessons.ts`：`live-checkout` 降为提示，命中时提示「线上目录只读，由 heya deploy 更新」，不再拦截。
- `src/agent/task-worktree.ts`：NEVER_REMOVE 加 `heya-releases`、`heya-live.legacy`。

## 手机

- `autoresign.sh` 的 `switch_target()` 改为：`releases/<target>` 存在且快速校验通过时，用 `cp -cR` 把 `apps/ios` 和 `apps/desktop/internal/features/english/sounds/keys/` 克隆到 `$HEYA_IOS_STATE/build/<target>/apps/…`（`project.yml` 第 37 行引用了 `../desktop/…`），在那里跑 xcodegen 和 xcodebuild。
- 构建阶段的提交号从 `HEYA_BUILD_COMMIT` 环境变量取（`project.yml` 第 56 行现在用 `git rev-parse`，草稿目录里没有 git），版本号 `CURRENT_PROJECT_VERSION` 同样由脚本传入（由 deploy-host 从 repo.git 用 `rev-list --count <sha>` 算出）。提交和构建号配对只看 `target-version` 一个文件（`<sha> <构建号>`，最后用 rename 写入），提交对不上就不构建。
- 续签是否走版本目录模式只看 `heya-ios-main` 是不是链接（只有 ios-target 会把它换成链接）。脚本本身已经在版本目录里、手机目录还没迁移时，照旧从旧工作树续签。
- 布局迁移那一单（`--migrate` 点名的主机还是旧工作树）不管 iOS 有没有改动都执行 ios-target，同提交 M→M 迁移也一样；后台待重启跳过手机部署时，也单独对那台做一步「迁移手机目录」。
- ios-target 只在 heya-live 已经是链接时才把 `heya-ios-main` 换成链接；还没迁的那台即使有同提交的版本目录也照旧用旧工作树。
- 续签不再 git fetch 或 checkout，也不创建版本目录（只有 deploy 写）。目标目录不在时记 `target-status` 为 `release-missing`，`heya deploy status` 的原因表加一行。
- 没有新目标的续签沿用上一次的构建目录。

## 迁移（每台一次点名的正式上线，一台一台来）

1. 先把含本设计的提交 M 用旧方式上线？**不需要**：编排器跑的是 example-mac-a 上的旧代码，旧代码不懂 stage。所以分两步：
   - 第 1 次上线（旧编排器、旧 deploy-host）：照旧 checkout 到 M。后台重启后跑的是 M。
   - 第 2 次上线（M 的编排器、新 deploy-host）`heya deploy --migrate <主机>`：只对点名的那台，preflight 看到 `legacy=1` → stage 目标版本 → switch 发现 heya-live 是真目录、目标支持版本目录 → 先把旧 worktree 的 HEAD 推进 repo.git 的 `refs/legacy/<host>`（借鉴设计 B，保住本地提交）→ `mv heya-live heya-live.legacy` + `git -C ~/code/ai/heya worktree repair` → 换成链接 → 空闲重启。
   - 第 2 次上线的目标可以就是 M 本身（stage M 后只换布局，后台按同一提交重启一次）。两次都是正常的空闲重启；验收 5 说的「一次正式上线」实际是这第 2 次，第 1 次只是普通上线。
   - 迁移只在点名时发生（用户要求先迁一台、核实后再迁第二台）：不带 `--migrate` 的上线对旧工作树主机一律照旧 checkout，已迁的主机照常换链接，两台可以长期一新一旧。这样并行会话的普通上线不会顺手把两台都迁掉。核实第一台后再 `heya deploy --migrate <另一台>`。点名的主机不存在、或目标还不支持版本目录时直接拒绝。
2. 迁移之后后台从 `heya-releases/<sha>` 的真实路径加载代码，以后换链接不再影响正在跑的进程（以前 checkout 会把运行中后台的懒加载模块换成新版，混跑两个版本，这一点也改好了）。
3. 回滚：`heya deploy rollback --to <迁移前提交>` 走 legacy 回退，回到今天的 worktree 方式。`heya-ios-main` 不自动换回（中途失败会丢手机目录、还要和续签抢锁），手动步骤见 troubleshooting「手动回滚到版本目录之前的提交后」；上线失败的自动回滚发生在手机目录迁移之前，碰不到这条。还没迁的那台回滚时一律走 git checkout，即使留着同提交的版本目录；只有本单自己把链接换回了工作树（journal 里有 `<编号>-restored`）时，回滚才按版本目录恢复链接。迁移时旧 HEAD 强推到 `refs/legacy/<标签>`（切换前已核对工作树干净），再次迁移不会被非快进挡下。

## 并发与崩溃

- 两单上线：编排器有部署锁，主机侧还有 `.lock` 和 `operations.lock`。
- 续签与上线：续签只读 `releases/<T>` 再克隆出去，复制时拿 `.lock`（独占，复制完马上放）；prune 保护 iOS 目标。
- 后台在跑 A 时换链接到 B：A 只读且受保护，A 的懒加载解析到 A 的真实路径，不会混版本。
- 任务的 cwd 在 heya-live：cwd 实际是 A，换链接不影响；prune 用 lsof 保护。
- stage 中途崩溃：只留下.staging，下次清掉。chflags 做到一半也还在.staging 里。
- 换链接是一次 rename，前后都是有效链接。switch 完成、重启前崩溃：journal 有 switch.done，回滚照常换回。
- 迁移和回到旧工作树时，heya-live 要在真目录和链接之间换：两次 rename 在同一个 node 进程里背靠背做完（`release_swap`），中间不夹 git 或其他命令，worktree repair 放在换完之后。只有两次系统调用之间被强杀才会留下没有 heya-live 的状态，这时编排器起不来，修法见 troubleshooting「heya-live 不见了」。
- 重装损坏版本：坏目录挪进.quarantine 和新目录改名到 `<sha>` 也在同一个 node 进程里背靠背做；只有新目录根的 uchg 是改名后才加，崩在中间时下次预检报 `flags` 并自愈。
- 依赖复用：只从旧工作树或通过深度校验的线上版本克隆 node_modules，绝不从损坏的版本克隆。
- 没有账本时版本目录校验不过：先按损坏重装，再登记基线，不把坏版本登记进账本。
- ssh 断线：沿用现有 journal 加状态轮询。

## 考虑过、没选

- 仍用 git 工作区，只加 uchg：git 本身要写.git，上线时要先解锁，窗口期照样能被改；回滚要重新 checkout，不是换指针。
- 后台从 tarball 解压运行：启动慢，看不到源码，钩子要多一层。
- 另建系统用户：老板已否。
- 以后台 commit 为真相（设计 B 的 adopt-daemon 默认采用后台版本）：后台可能被异常重启到漂移版本；确定的方向是「链接拨回账本版本」。只在没有账本时用作基线。
- 设计 B 的独立工作区 clone `heya-src`：又多一个可写工作区；裸仓库就够用。
- 设计 B 的独立迁移命令 `heya deploy migrate`、`bin/heya-migrate`：迁移仍由 switch 完成，只多一个 `--migrate <主机>` 选项决定哪台走版本目录，少一套入口。

## 设计比较记录

- 设计 A（Claude Opus 5.5，本会话）约 15 分钟；设计 B（DeepSeek V4.1 Flash，只读）约 5 分钟。
- 评分标准：封死写入、崩溃一致、漂移自愈无人工、接口小、迁移与回滚、不易被改坏。A 合计 28.5，B 合计 24.5；B 输在接口面（5 个新模块加一张意图表）、迁移另起入口、默认采用后台版本。
- 从 B 补进：快速/深度两种校验、plist 环境变量里设 NODE_COMPILE_CACHE、迁移时把旧 HEAD 保存到 `refs/legacy/*`。
- 评委：派给第三家（混元 Hy4）时座位连续开不了工、被熔断，同家备用也不可用，所以没有评委意见。
