# 部署与运维经验（给下一个接手的会话）
> Updated: 2026-11-04 · Status: active（坑已并进 troubleshooting.md）

**Key points**
- 线上配置的正本在 `~/code/ai/sample-private-project/config/example-mac-a.json`（ 起，用当时的线上配置做正本）：改配置在那里改、跑 `scripts/test.sh`、提交，再 `scripts/install.sh --config example-mac-a` 装到 `~/.heya/config.json`（原文件自动备份）并重启 daemon。别的会话直接改了线上 `~/.heya/config.json` 时，先把差异合回 sample-private-project 再装，不然会被冲掉。
- brew 升级 node 前设 `HOMEBREW_NO_INSTALL_CLEANUP=1`，升完 bootout、重新 `heya launchd render`、bootstrap，再 cleanup。
- 这个仓库常有别的会话并行开发和部署：部署前核对 HEAD 和线上 `~/.heya/config.json` 的 mtime 没被动过，上线时间先跟并行会话对一下。
- 只在 worktree 分支里开发，线上配置变更按部署流程处理。合入主线用 `heya merge`，在提交排队时由老板审批。可直接运行，或用 `cd <目录> && heya merge`，支持字面的 `PATH`、`HEYA_HOME` 前缀。PATH 找不到 heya 时请用可执行文件的完整路径。非主线推送按现有守卫审批。
- 踩过的坑（ssh 下钥匙串、本地模型 500、Node 路径、弹窗、Bark 等）都在 [`troubleshooting.md`](troubleshooting.md)，按症状查。


- 老板的称呼只在 sample-private-project 的配置里改；非 Heya 自带引擎运行时 App 称呼只读。

## 部署

- 两台源码后台与 Heya 上线用 `heya deploy`。上线预检、测试记录、空闲重启和回滚步骤见 [两台 Mac 上线](deploy.md#两台-mac-上线)。
- 本机自愈、LaunchAgent 配置和计划维护见 [部署文档](deploy.md#本机后台自愈)。配置变更仍需经对应服务的更新流程。

- 守卫规则（`agent.guard.rules`）在 sample-private-project 的配置里。不带 `id` 的编号按位置算（`config:N`），加、删、挪规则时注意编号会变；2026-11-03 从内核挪过来的 8 条带固定 `id`，放在末尾，不影响前面的编号。
- 反复踩的坑写进 `src/agent/lessons.ts`，不再只记在长期记忆里：守卫钩子命中当场拒绝并给出正确写法，不弹卡；命中记在 `~/.heya/agent/lessons.log`。Bash 那几条可加 `HEYA_LESSON_OK=<id>` 放行；主工作区 `src/`、`bin/` 的 Edit/Write 一律拒，要在独立工作树里改。加一条就在 `test/agent-lessons.test.ts` 补一对「拦住／放过」。
- 教训往最高一层修（，学 pstack 的 correct）：先看能不能从设计上让错误写不出来（只在一处登记、删掉会被照抄的旧写法），再看测试，再加 `lessons.ts` 拦截，最后才写文档或记忆，文档和记忆没东西拦。新加的检查要拿当初那次真错跑一遍，确认它会报错。每条规矩靠什么拦，见下面「规矩和拦截对照」。
- 流程：先算线上配置与清单的 diff keys，只接受预期差异 -> bootout -> 备份（`~/.heya/backups/<时间戳>-<主题>`，旧配置存 `config.json.bak-YYYYMMDD-<主题>`）-> 换配置 -> `heya launchd render` 与现有 plist 比对 -> bootstrap。改配置也要重启 daemon。`backup.keepManual=3`：手动备份只留最新 3 个，要长期留的移出备份目录。
- Node 路径变了 daemon 拉不起来：见 `troubleshooting.md`「brew 升级 node 后 daemon 一崩就拉不起来」。
- 验证记忆是否已注入：看 durable `state.db` 的 `document_revisions`（agent 配置文档）最新修订，不要只看 `entries` 里的 `pi.system`（那是模型请求时的快照，下一请求才出现）。
- 新增分身可用的 skill（例如 sample-profile）时同时加 `agent.skills` 和守卫；分身下次开新会话才带上。外部 CLAUDE.md 引用弹窗见 `troubleshooting.md`。

## 规矩和拦截对照

每条规矩写清靠什么拦，从强到弱：结构（写不出错的）、类型、检查脚本、测试、拦截（`src/agent/lessons.ts`，命中当场拒绝）、审批卡、只靠文档。「真犯过」写当初那次真错；拦截那几条的真错原样收在 `test/agent-lessons.test.ts`「each lesson stops the mistake it was written for」，加一条拦截就把它当初那条命令补进去，这张表也加一行（同一个测试核对表里有每个 id）。只靠文档的规矩被老板纠正第二次，就升级成上面能拦的一种；已经不可能再犯的删掉。每周反思（下一节）按这张表提建议。

| 规矩 | 靠什么拦 | 真犯过 |
| --- | --- | --- |
| 磁盘抹除与绕过暂存删除受保护目录硬拒，不能豁免 | 拦截 `delete-redline` |， 补齐删除红线 |
| heya 主工作区不直接改 `src/`、`bin/` | 拦截 `heya-main-edit` | 10-30 改 `guard.ts` 一存盘，所有会话的工具全被拒 |
| 主工作区和 skills 仓库不整片 add/commit -a/stash/checkout. | 拦截 `shared-tree-sweep` |  把别人没提交的活 stash 走 |
| heya 仓库只跑相关测试 | 拦截 `full-test`（只管 heya 仓库） | 10-12 起多次；别的仓库只靠文档， 在 iphone-use 跑全量又被说 |
| 不跑 sudo 探测 | 拦截 `sudo-probe` | 10-20、10-29、11-01（为一句 `sudo -n true` 等了半小时） |
| 类型检查不用 `npx tsc`、裸 `tsc` | 拦截 `typecheck-wrapped` | 10-30：rtk 把它改成 `rtk tsc`，用全局旧版，报几千个假错。`npm run typecheck` 经 rtk 结果正确（ 放错验过），不拦 |
| 两台后台和手机构建目录的代码用 `heya deploy` 更新 | 拦截 `live-checkout` |  |
| 重启 daemon 用 `heya daemon restart --if-idle` | 结构（这条命令只记请求，daemon 空闲时统一重启）+ 拦截 `daemon-restart`（ 起也拦 `launchctl kickstart … ai.heya.daemon`） | 11-04 之前手动 kickstart 近 190 次 |
| 平常不用马上重启 `heya daemon restart --now` | 拦截 `daemon-restart-now`（事故时加 `HEYA_LESSON_OK=daemon-restart-now`） | 11-12 几单并行各自重启，三个多小时重启 21 次，电脑版 Heya 隔八九分钟连不上一次 |
| 本机 iphone-use 不 upgrade | 拦截 `iphone-use-upgrade` | 11-05 |
| heya 的服务不手写 `launchctl bootout/bootstrap`，用 `bin/launchd-safe`；只写域不点服务的整域 bootout 也拦，脚本里出现 launchd-safe 字样不再整段放行 | 拦截 `launchd-reload` | 11-26 |
| Chrome for Testing 启动带 `--use-mock-keychain` | 拦截 `cft-mock-keychain`（ 起认出用变量启动的） |  在老板屏幕上弹钥匙串框 |
| 任务终端里不直接 `open` Heya | 拦截 `heya-open-hc` | 10-30，Heya 随任务关闭被一起结束 |
| 快进合并后删分支用 `&&` | 拦截 `ff-then-semicolon` | 10-29、10-31，快进失败分支照删 |
| rm 的目标写成完整绝对路径 | 拦截 `rm-unresolvable` |  卡在确认框上 |
| 任务子接口只在 `TASK_ROUTES` 登记 | 结构 + 测试（`test/app-tasks.test.ts`「task routes」） |  三处手写，POST 兜底成了关任务 |
| 改 `guard.ts` 读得出旧 guard.json | 测试（`test/agent-guard.test.ts` 冻结 11-06 的 guard.json） |  |
| 改人设跟着改哈希 | 测试（`test/agent-seat-dispatch.test.ts`） |  漏两次 |
| 业务文件 ≤ 800 行，超标的只许变短 | 检查脚本（`npm run typecheck` 里的 `scripts/line-limit.ts`）＋提交前钩子（`--staged`） |  漏跑； 调高基线、TasksView.swift 超标到每周体检才发现 |
| Heya 功能模块不碰主体 | 检查脚本（`scripts/feature-boundary.ts`） | 没犯过 |
| TS 只用可擦除语法、相对导入写 `.ts` | 类型（`tsconfig.json` 的 `erasableSyntaxOnly`、`allowImportingTsExtensions`） | 没犯过 |
| 只有 `src/core/` 引 `@earendil-works/*`，只有 `src/channels/discord/` 引 `discord.js` | 只靠文档 | 没犯过 |
| 依赖锁精确版本 | 只靠文档 | 没犯过 |
| 测试离线、`HEYA_HOME` 指临时目录 | 只靠文档（各测试自建临时目录） | 没犯过 |
| 跑测试和部署以线上后台实际用的 node 为准（example-mac-b 是 /opt/homebrew/bin/node v24.22.2） | 只靠文档 | fnm Node 23 下 launchd、heya-outer 测试失败过 |
| `git cherry-pick` 前加 `TZ=UTC` | 只靠文档 | 没记过 |
| 重活先看占用、省着跑 | 结构（`scripts/test.mjs` 自降到 nice 10、限并发）+ 文档 | 10-30 两次； 又说「要考虑 cpu 性能」 |
| 模拟器同时只开一个、用完就关 | 只靠文档（长期记忆） | 「怎么开了两个模拟器」，第二次 |
| 回复和回报用中文 | 只靠文档（人设、派单说明） | 、 老板都回了一句「中文回答」 |
| 老板没说要发推就不发 | 审批卡（`x_post` 是 danger）；回复推文（`x_reply`，write 免批）只靠文档 |  |
| 扫二进制不用包装过的 grep | 只靠记忆 | 出过一次 |

## 每周反思

- 学 pstack 的 reflect：每周翻一遍老板的原话、长期记忆里标了「纠正」的卡、拦截命中和放行，分成「采纳 / 不采纳 / 待办」交用户批，批了才改规则，不自动改。
- 素材用 `heya reflect [--days N]`（默认 7 天）：只收不改，读所有会话里老板的原话，所以和 `heya history` 一样只有老板本人和私有座位上的主会话能跑。原话去掉按钮文字、「按你的建议做」、催进度和重复的，按会话分组；带「又错了」「说过」「别再」这类说法的标 ★ 放前面，没标的也要逐条看（关键词只抓得到少数， 首跑一周 485 条只抓到 1 条，「我们只要测试主线和改动的代码就可以了」这种都没标）。拦截列出本周和记录以来的命中，从没命中的、规则已删的都标出来。
- 分类按对照表：只靠文档又被纠正第二次的进「采纳」，写清升级成哪一种拦法；已经有结构或拦截管着的、或一次性的偏好进「不采纳」并说理由；要先查证或设计的进「待办」。
- 定时由主会话排：`heya schedule add --title 每周反思 --weekly 'Sat 09:00' '<到点要做的事>'`。

## App 与 iOS

- 入口、隧道、Access、Bark 的配置步骤见 `docs/deploy.md`「App 入口」；真实主机名、收件人 key、Team ID、设备标识都是私人值，只在线上配置、`~/.config/heya/ios.env` 和私有记忆里。
- 两台 Mac 上的 Heya 和手机安装用 `heya deploy`。手机在线后由各机的重签任务补装，运行 `heya deploy status` 查进度。
- 免费 Apple ID 签名最多 3 个 App：14 Pro 已卸载班车 App 让位给 heya。
- 配对串含一次性配对码：`heya app pair --local` 由本机 Heya 自己跑，配对串绝不经会话输出（ 起不再带 Access token，也不给手机）。
- NotifyHub 202 不投递：见 `troubleshooting.md`。
- 朋友版在 lume 虚拟机里验收：克隆 `heya-vm` 秒级完成，但设置助理要 VNC 手点；dmg 加 `com.apple.quarantine` 模拟下载，必须用访达拖进「应用程序」（命令行拷的会被 App Translocation 搬走运行，引导停在「先拖进应用程序」）；系统设置「隐私与安全性」用 `x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Security` 直接跳到「仍要打开」；Gatekeeper 弹框挂着时 `ps`、`pgrep` 会卡住，命令加超时。登录用假 API key（`codex login --with-api-key`）跳过，别在宿主机跑 `claude auth login`。
- 朋友版自动更新的坑：
  - mygo 打包时 `updates.url` 必须是 https。运行时只有回环地址才许用 http，所以试更新要用真实地址：`HEYA_UPDATE_URL`、`HEYA_DL` 指向 Oracle 的 `dl/heya-test`。
  - 清单里的整包、增量地址是写死的绝对地址，给别处打的包不能拿来发。
  - 私钥不进仓库、不进日志。
  - 自己读 mygo 的更新清单（`internal/updatesource`）要用和 mygo 同一个 JSON 库 `encoding/json/v2`：它区分大小写、拒绝重名。换成旧的 `encoding/json`，`{"url":A,"URL":B}` 会读成 B，而 mygo 装的是 A。
  - 打包时往 Go 里写值用生成的 `dist_build.go`（更新目录、凭据存文件的开关、报告地址），不用 `-X`：变量改了名，`-X` 不报错，朋友版就悄悄不更新了。
  - `mygo.NewMenu` 不跳过 nil 项，按条件加的菜单要先拼好切片再传。
  - 往外发 Heya 的记录用白名单，不用「去掉几种样子」（`internal/report`，codex-sol 评审）：panic 的内容、图片出错的 `err` 都可能带文件名；macOS 的.ips 把 `/` 转义成 `\/`，路径写成 `\/Users\/名字`；heya.log 的 `request` 已省掉网址参数，`err` 里却是完整网址，带着附件的文件名（`?name=`）。Heya 日志加新字段时，要发就加进 `report` 的 logKeys；新报错要发就把开头加进 logErrs（只发开头、状态码、heyaCodes 里的 heya 错误代码和网络问题类别）；Heya 新认一个 heya 错误代码要加进 heyaCodes（TestHeyaCodesAreTheOnesHeyaTellsApart 会扫源码报漏的）；.ips 新字段加进 ipsReport 并写清格式。
  - macOS 上 0600 不等于只有本人能读：目录带可继承的 ACL（`chmod +a "… file_inherit"`）时，新文件会继承，`Mode().Perm()` 看不到。存密钥的文件写入前先 `/bin/chmod -N`。读的时候 `os.Open` 遇到 FIFO 会一直等写端，要加 `O_NONBLOCK|O_NOFOLLOW`，再检查是不是普通文件。
  - macOS 自带的 rsync 是 openrsync：`--chmod` 只认符号写法（`u=rw,go=r`），不认 `F644`、`0644`，而且要加 `-p` 才生效。
  - 刚从 heya-vm 克隆的虚拟机还停在设置助理（自动更新、Apple 账号、FileVault 几页）。它挡在前面时，VNC 的鼠标能用，键盘输入进不了别的窗口，先把这几页点完。
  - 在虚拟机里试 HTTPS 更新：
    1. 自己签一个 CA。
    2. 在虚拟机桌面开终端跑 `security add-trusted-cert -r trustRoot -p ssl -k ~/Library/Keychains/login.keychain-db ca.pem`，再用 VNC 输密码。ssh 里跑会报没法弹框。
    3. 服务器用 App 引擎里的 node 起。
  - 改 `src/daemon/engine.ts` 时，别让老板的 daemon 也去看 `engine.json`：老板的检出在 `~/code/ai/heya`，`src/daemon/../../../engine.json` 正好落在 `~/code/ai/` 下。现在靠「daemon 的 Node 就是引擎里那个」来分。

## 真机测试和其他教训

已并进 [`troubleshooting.md`](troubleshooting.md)（「分身会话」「App 与提醒」「测试与开发」几组）。

## 私人配置

- 使用冷备配置时，由 `~/.heya/standby.json` 控制 daemon 是否启动。它独立于 LaunchAgent 配置，重装 launchd 不影响接管状态。远端任务进行中断连 5 分钟会收到「断在半路」回报，任务保持打开。
- 人设公共部分使用中性称呼。可通过 `callName` 与 `personal` 设定称呼和私人 Markdown 目录。习惯保存在 `HEYA_HOME/habits.md`。称呼更新立即用于新生成的说明，已存在的会话与消息保持原样。
