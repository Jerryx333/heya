# 部署 heya

LaunchAgent 需要用户登录后才运行：机器开机但无人登录时不会启动，注销后也不会继续运行。以下操作在跑 heya 的 Mac 上以运行 heya 的用户执行，不用 sudo。

## 两台 Mac 上线

主机的 `$HEYA_HOME/config.json` 加入 `"deploy": {"host":"<主机 SSH 名>","peer":"<另一台 SSH 名>"}`。另一台的任务实例配置 `"deploy": {"host":"<主机 SSH 名>"}`。两端需以 SSH 非交互连接，主、备状态目录分别为对应账户的 `~/.heya`、`~/.heya-peer`，线上源码目录均为 `~/code/ai/heya-live`。主机登录图形会话后，用 `heya launchd render deploy --checkout <线上目录>` 生成模板，再用 `bin/launchd-safe ensure ai.heya.deploy <plist>` 安装。备用机无需这个模板。

首次启用时，两台 daemon 都需要已运行支持 `heya status --json` 的 `commit` 字段的版本。没有历史部署记录时，编排器用 daemon 启动时记录的 `commit` 和线上 HEAD 比对，作为第一次预检的基线。

- `heya deploy --dry-run` 只读两台状态，输出目标、测试清单和数据兼容要求。预演使用本地已有的 `origin/main`。正式运行时先 fetch，再解析目标。
- `src/` 下的 DDL 变更触发数据库副本演练，覆盖 Store 构造时调用的各模块迁移。独立 cutover 由 daemon 启动时执行，超出副本演练覆盖范围。预演会列出可能不可逆的 DDL 及放行要求。供应商和账号等启动迁移相关模块有变时，也会演练旧版读取新版写出的文件。旧版读不了时，人工确认并使用 `--allow-schema` 才能继续正向部署。配置的 `agent.guard.rulesFile` 写成 `~/` 开头时，正向演练和自动回滚演练都把这个规则文件按原相对路径带进副本目录（路径只许普通字符、不经软链接、不超过 1 MiB，否则这一步报错），绝对路径照原样读取。
- `heya deploy check [ref]` 用线上 Node 在临时 worktree 运行指定提交的测试门槛。部署时缺少通过记录会自动测。失败记录和报告包含脱敏的失败用例名及可取得的断言。
- `heya deploy [ref] [--migrate <主机>] [--no-wait]` 在主机排队。`--migrate` 把点名的那台从 git 工作树迁到只读版本目录（见 [版本目录设计](design/deploy-releases.md#迁移每台一次点名的正式上线一台一台来)），不点名的上线不迁任何一台。默认等待，从对端提交后最多等 3 小时，超时退出 5，部署仍在进行，可用 `heya deploy status <id>` 继续查看。`--no-wait` 返回部署编号。状态和完整日志在主机的 `heya.db` 与 `$HEYA_HOME/deploys/`。
- `heya deploy status [id] [--json]` 查看两台后台、relay、Heya 和手机补装状态。Heya 报告列出各机从日志核实的换版前提交和换版后提交。后台遇到一次有证据的同提交账号变更重启时，重新观察 90 秒。待补装的手机写明真实原因，见下面「手机补装」。若后台一直忙，已切换的代码会在下一次后台统一重启时生效。
- `heya deploy rollback [--to <commit>]` 恢复两台代码，保留通过演练的现有数据。自动回滚会另外恢复切换前的 [启动迁移文件快照](design/deploy.md#启动迁移文件和报告)，保留数据库。反向差异中发现可能不可逆的 DDL 时会在报告提示，并继续执行 Store 副本演练。演练失败或回滚失败时，按报告先核对两台 HEAD、后台 PID 和 `commit`，再参照本文回滚流程制定人工恢复步骤。
- 部署退出码 0 表示全部成功，1 表示失败且已回滚，2 表示上线门槛拒绝，3 表示部分成功或待生效，4 表示其他执行错误或回滚失败，5 表示发起端等待超时。

### 手机补装

- 续签任务是 GUI 会话里的 LaunchAgent `<HEYA_IOS_LABEL_PREFIX>.ios-autoresign`（两台都是 `ai.heya.ios-autoresign`），每 30 分钟跑一次线上目录 `~/code/ai/heya-live/apps/ios/scripts/autoresign.sh`，在 `$HEYA_IOS_STATE/build/<sha>/apps/ios` 构建。签名要读登录钥匙串，经 ssh 直接跑会报 `errSecInternalComponent`，所以只能由这个任务来跑。
- 上线到手机这一步（`deploy-host ios-target`）先把 `heya-ios-main` 指向已准备的版本，写入 `target` 和 `target-version`（`<提交> <由裸仓库算出的构建号>`，续签只认这一份配对），再用线上目录的 `install-autoresign.sh --print` 生成任务配置（环境里带 `HEYA_IOS_APP_DIR`、`HEYA_IOS_CONFIG`、`HEYA_IOS_STATE`）。按 `launchctl print` 里实际加载的脚本和环境判断，和要的不一样（没装、跑的是别处的旧脚本、构建目录或配置路径变了）就经 `bin/launchd-safe` 装上或换上，然后触发。换任务时先拿续签自己的锁 `lock.d`（续签正在跑就等，最多 10 分钟；超过一小时的旧锁按续签脚本的规则清掉；已加载的旧任务用别的状态目录时两个目录的锁都拿；旧任务环境里没写状态目录时，按它读的配置或默认目录算），换完核对实际加载的脚本和环境，放锁再触发，免得卸载打断构建、把挪开的描述文件留在备份目录。等不到锁、装不上、被停用（不管是否已注册）、换装失败、换装后核对不符或触发失败时这一步报错并写明原因（新装失败恢复原 plist 或不留 plist，手动安装同样）。失败的这一步按部署编号留了记录，同一编号不会重跑，修好后下次上线（新编号）再换，不再从 ssh 硬跑续签。手动重装同样用线上目录：`~/code/ai/heya-live/apps/ios/scripts/install-autoresign.sh --app-dir ~/code/ai/heya-ios-main/apps/ios`。
- 续签从只读版本目录快检并克隆 iOS 源码和音效资源到可写构建目录，保留最近两份。没有新目标时沿用上次构建目录。
- 续签脚本每次运行写 `last-run`（`时间 这一轮读到的目标提交`），并给每台手机写 `result-<设备哈希>`（`时间|结果|当时的目标提交`，结果是 offline、tools、signing、build、install、installed）。签名类只认明确的诊断（errSec…、`Command CodeSign failed`、`error: No profiles for`、`error: Signing for …` 等），另外构建成功但描述文件没续上也记签名；普通编译错误记 build。`heya deploy status` 只认目标提交和现在一致的结果；主机目标已换成更新的提交时，查旧部署写「主机目标已换成 <提交>，这次的版本不再补装」，不把新目标的原因写回旧部署。待补装原因按以下顺序取第一个成立的：

| 状态里写的 | 意思 | 怎么办 |
| --- | --- | --- |
| 续签任务没装上（要在图形登录会话里装） | gui 域里没有这个任务 | 在那台 Mac 的图形会话里跑上面的手动重装 |
| 续签任务被停用（launchctl disable） | 任务被停用 | `launchctl enable gui/$(id -u)/<标签>` 后再上线或手动重装 |
| 续签任务用的是旧脚本，没有换版逻辑 | launchd 实际跑的不是线上目录的脚本 | 下次上线自动换；急的话手动重装 |
| 正在构建或安装 | 续签正在跑（`lock.d` 在） | 等 |
| 续签任务还没按新目标运行 | 还没有哪一轮读到这个目标（`last-run` 里的提交不是它） | 看 `launchd.err`；刚触发的稍等 |
| 检出有改动／检出位置不符／目标提交拉取或切换失败／目标版本无法核实 | 换版被跳过（`target-status`） | 清理 `heya-ios-main` 检出或网络后等下一轮 |
| 目标版本目录缺失或校验失败 | 续签无法准备目标源码（`release-missing`） | 重新部署目标版本 |
| Mac 上找不到 Xcode 的 devicectl | `xcrun --find devicectl` 失败 | `xcode-select` 指回 Xcode |
| 签名失败（钥匙串、证书或描述文件） | 构建输出里有签名类报错 | 看 `autoresign.log`；钥匙串锁着或 Xcode 账号掉了 |
| 构建失败 | 其他构建错误 | 看 `autoresign.log` |
| 安装失败（可能锁屏） | 装到手机失败 | 解锁手机等下一轮 |
| 离线／手机离线 N 天 | 手机不在 Mac 的 Wi-Fi 上也没插线 | 让手机连上同一 Wi-Fi |
| 等候安装 | 还没有这个目标的结果 | 等下一轮 |


## 合入主线

任务用 `heya merge [<分支|worktree>] [--from <任务>] [--no-wait] [--json]` 合入主线。提交时弹一张卡，列出仓库、分支、提交号和 patch-id。省略 `--from` 时，回报送回发起任务。编排机由 `heya setup --start` 注册 `ai.heya.merge`。

- 发起方把已提交的分支推到 `refs/heads/merge/<名>-<n>` 中转分支，编排机排队串行处理：专用干净克隆变基到最新 main，跑门槛并与 main 基线对照（只拦新增失败），通过后用 `--force-with-lease` 只快进推送。main 在处理中被别人推动时自动重排一次。
- `heya merge status [id]` 查看进度。冲突、新增失败、无法比对、超时都会写明原因回给发起任务；告警只进要事和 Mac 通知（不推手机，决定 #354）。
- `heya merge --local` 只在本机干净克隆里同步和跑门槛，报告结果，只推中转分支。
- 无冲突且 patch-id 一致时沿用原审批。补丁变化时记录「要重批」。解决冲突或补丁变化后，发起任务同步主线并重新提交审批。
- 守卫拦截任务直接推默认分支。服务不可用时，经老板同意可在直接推送命令前加 `HEYA_LESSON_OK=merge-queue`，仍需通过原推送审批卡。设计见 [合入排队](design/merge-queue.md)。

## 安装

确认 Node ≥ 22.19、仓库及已安装的锁定依赖可用，先通过 `npm run -s typecheck` 和 `npm test`。从仓库目录设置命令搜索路径和状态目录（自定义时使用绝对路径）：

```sh
cd ~/code/ai/heya
export PATH="$PWD/bin:$PATH"
export HEYA_HOME="${HEYA_HOME:-$HOME/.heya}"
mkdir -p "$HEYA_HOME/logs" ~/Library/LaunchAgents
chmod 700 "$HEYA_HOME" "$HEYA_HOME/logs"
```

准备 `$HEYA_HOME/config.json`，Discord 配置见 [discord-setup.md](discord-setup.md)；不用 Discord 时可以不写 `discord` 段，只用 Heya（要配 `app` 和分身模式，从 `deploy/config.app-only.example.json` 开始）。模型用 `apiKeyCommand`、Discord 用 `tokenCommand` 从运行用户的登录钥匙串读取密钥；登录钥匙串需解锁并授权实际 Node 可执行文件访问。LaunchAgent 不继承交互 shell 的环境变量，模板只设置 HEYA_HOME 和 PATH，使用 `apiKeyEnv` / `tokenEnv` 时需另行提供对应的运行环境，不能把密钥写进 plist。PATH 默认 `/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin`；工具或密钥命令依赖其他目录时在配置里写 `"launchd": { "path": "..." }`，须为冒号分隔的绝对路径、无空项，否则 render 报 `Invalid config`。例如工具装在 `~/.local/bin` 时写 `<家目录>/.local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin`。改 PATH 后重新 render 并重新加载才生效，不要再手工用 plutil 改 plist。

渲染 Node 路径时，先用配置 `launchd.node`（可执行的稳定绝对路径），未配置时沿用同名已装 plist 中可执行的稳定 Node，再选择本机稳定路径。fnm 的 `fnm_multishells`、nvm 等依赖版本管理器的路径不能写入模板。找不到可用 Node 时，使用已安装的稳定 Node 或配置 `launchd.node` 后重试。重新渲染已有服务时先输出到临时文件，保留原 plist 供查找 Node 和失败恢复。

部署或合入 worker 有 PID，或该队列自己的锁、共享测试位被占用时，`heya setup` 和 `launchd-safe reload` 拒绝替换该队列的 plist。忙时返回 75 并保留原 plist，等任务结束后重试。跨机设置会提示忙的队列，并继续处理另一队列。部署 worker 收到 SIGTERM 或 SIGINT 时向已登记的子进程组发送 SIGTERM，并把信号原因记到本单日志与部署账本。若已进入 running，核对两台线上 HEAD 与 launchd PID，等待对端 watchdog.pause 到期。下次启动将中断的单结为失败并保留原因。

先停止任何手动启动的 daemon（向其 PID 发 SIGTERM 并等待退出），再渲染和加载：

```sh
heya launchd render > ~/Library/LaunchAgents/.ai.heya.daemon.new &&
  mv ~/Library/LaunchAgents/.ai.heya.daemon.new ~/Library/LaunchAgents/ai.heya.daemon.plist
plutil -lint ~/Library/LaunchAgents/ai.heya.daemon.plist
bin/launchd-safe ensure ai.heya.daemon ~/Library/LaunchAgents/ai.heya.daemon.plist
heya status --json
launchctl print gui/$(id -u)/ai.heya.daemon
```

`render` 只向 stdout 打印 plist，不安装、不创建目录、不调用 launchctl。模板记录当前 `process.execPath` 和仓库 `src/cli.ts` 的绝对路径；移动仓库或换 Node 后需重新渲染。日志目录必须在 bootstrap 前存在。正常退出不会自动拉起；崩溃会拉起，间隔至少 10 秒。

daemon 启动及每日清理时，两个日志文件超过 5 MiB 就原地保留末尾 1 MiB（去掉首个半行并加轮转时间戳），不更换 inode。

查看日志：

```sh
tail -n 100 "$HEYA_HOME/logs/daemon.out.log" "$HEYA_HOME/logs/daemon.err.log"
```

## 本机后台自愈

在后台使用的上线目录运行以下命令，先确认 `$HEYA_HOME/logs` 存在。peer 使用自己的 `HEYA_HOME`，将命令里的 `watchdog` 换为 `peer-watchdog`（渲染类型、plist 文件名和标签）。`heya computer sessions` 也会根据远端已有的 peer daemon plist 生成 peer 模板，首次加载仍按下面的步骤执行。

```sh
plist="$HOME/Library/LaunchAgents/ai.heya.watchdog.plist"
heya launchd render watchdog > "$plist.new" &&
  plutil -lint "$plist.new" &&
  mv "$plist.new" "$plist" &&
  bin/launchd-safe start ai.heya.watchdog "$plist"
```

已经加载的 watchdog 需要换模板时，用 `bin/launchd-safe reload <标签> <现有 plist> <新 plist>`。保持同一个 `HEYA_HOME`。watchdog 每 30 秒查一次，根据 daemon 启动时写下的模式决定是否探活分身 socket。新 PID 有 5 分钟启动宽限。日志在 `$HEYA_HOME/logs/watchdog.log` 和 `watchdog.err.log`，每个文件达到 1 MiB 时轮转并保留一份旧日志。

更换 daemon 模板用 `launchd-safe reload`，它在卸载和重新注册之间一直持有巡检用的锁。需要把 daemon 留在卸载状态进行迁移或维护时，先暂停对应实例。暂停文件内容为 Unix 过期秒数。以下示例暂停 15 分钟，维护完成删除即可立即恢复巡检。空文件或非法内容会维持暂停，直至修正或删除。

```sh
printf '%s\n' "$(( $(date +%s) + 900))" > "$HEYA_HOME/watchdog.pause"
# 维护完成
rm -f "$HEYA_HOME/watchdog.pause"
```

要长期停用 daemon，用 `bin/launchd-safe stop <daemon 标签>`。watchdog 尊重 launchd 的停用状态和 `~/.heya-standby/ACTIVE`。跨机恢复也尊重停用状态与同一份暂停文件。暂停文件格式无效时会写日志并发一次告警，修正后才能继续巡检。

## 分身模式（herdr-core）

分身的会话跑在 herdr-core（`hc`）里，由第二个 LaunchAgent `ai.heya.hc` 托管；heya 经它的 Unix socket（`~/.local/state/herdr-core/heya/heya.sock`）收发，令牌和老板消息不进任何进程的参数。它和 daemon 互不依赖：hc 不在时分身提示联系不上并自动重试，heya 重启也不影响 hc 里在跑的会话。不改 `~/.claude/settings.json`。要求 Claude Code ≥ 2.1.295、codex ≥ 0.165（更旧的不上报状态，分身会一直等不到空闲）。

旧的 herdr 托管方式（`ai.heya.herdr`、`heya launchd render herdr`、`agent.herdrBin`） 移除。`agent.runtime` 必须写 `"hc"`：没写或写了 `"herdr"` 的老配置 daemon 起不来，报错里写明怎么改，heya 不会替你悄悄换。还装着 `ai.heya.herdr` 的机器，换好后 `launchctl bootout gui/$(id -u) ~/Library/LaunchAgents/ai.heya.herdr.plist` 并删掉那个 plist。

```sh
curl -fsSL https://releases.herdr.dev/core/install.sh -o /tmp/hc-install.sh   # 先读一遍再跑
HC_INSTALL_DIR=$HOME/.local/bin sh /tmp/hc-install.sh                          # 装到 ~/.local/bin/herdr-core
heya launchd render hc > ~/Library/LaunchAgents/ai.heya.hc.plist
plutil -lint ~/Library/LaunchAgents/ai.heya.hc.plist
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/ai.heya.hc.plist
HC_SESSION=heya ~/.local/bin/herdr-core server status   # 有 version 即可
```

plist 用 `env -i` 只传 HOME、USER、LOGNAME、SHELL、LANG、TERM、PATH、HC_SESSION（PATH 同 `launchd.path`，要能找到 `claude`），分身 pane 只继承上面列出的变量。改 PATH 或 herdr-core 路径后重新 render、bootout、bootstrap。`heya launchd render hc` 按当前终端的 `LANG` 渲染、不读已装配置：更新已装的 plist 时先渲染到别的文件，把 `LANG=` 改成原值、`plutil -lint` 通过后再替换（或直接跑 `heya setup`，它沿用已装的 `LANG`）。core 必须由这个 LaunchAgent 在登录会话里起（`serve` 前台运行，崩溃由 launchd 拉起，终端由独立的 holder 进程持有、不受影响）：从 SSH 或别的环境用 `hc` CLI 碰一个没在跑的 core，会按调用方的环境自动起一个，Claude 在那里读不到钥匙串，报 "Not logged in"。升级：`HC_SESSION=heya ~/.local/bin/herdr-core update`（分身不中断）。

开启分身：在 `$HEYA_HOME/config.json` 加 `"agent": { "kind": "claude", "runtime": "hc" }`（可选 `hcBin`，默认 `~/.local/bin/herdr-core`；`model`、`effort`、`instructions`、`guard.rules`），重启 daemon。第一次起分身会在 `$HEYA_HOME/agent/home` 弹 Claude 的工作目录信任框，heya 会自动选 Yes（"Yes, I trust this folder"）；自动处理失败时才需要人工：老板在本机 `HC_SESSION=heya ~/.local/bin/herdr-core attach <分身名>` 进去，用方向键选 Yes 后回车（默认选中的是 "No, exit"，不要直接回车），然后按 Ctrl+\ 分离（不要退出 Claude）。之后检查 `$HEYA_HOME/agent` 及其子目录为 0700，guard.json、CLAUDE.md、context 文件为 0600。

旧会话转录存档：主会话换会话后，daemon 把旧会话的 Claude 转录或 codex rollout 以 gzip 存到 `$HEYA_HOME/agent/transcripts/<会话编号>.jsonl.gz`（目录 0700、文件 0600，记在 `heya.db` 的 `agent_transcript_archives`）；启动时和之后每小时也补存一遍原文件还在、没存过或变长了的旧会话。`heya history` 先读原文件，原文件被 Claude Code 按保留期清掉以后读存档。保留上限在 `agent.transcripts`：`keepDays`（默认 365，7–3650，只留结束不满这么多天的会话）和 `maxMiB`（默认 1024，16–102400，总大小超了先删结束最早的）；超限删掉的会话不再重存。存档是原样副本，含工具输出，可能有密钥，不进每日备份；删掉某份或整个 `agent/transcripts` 目录后，原文件还在的会话下次扫描会重存，原文件已没有的就读不到了。代码回滚到不含这项的版本时目录和表都不会被读，留着无害。

关闭分身（回滚）：从配置里去掉 `agent`，重启 daemon，私聊和老板频道回到轻量模式。hc 服务可以留着，或者 `launchctl bootout gui/$(id -u) ~/Library/LaunchAgents/ai.heya.hc.plist` 一并停掉。

### Claude 长期令牌

配置里写 `agent.claudeTokenCommand: ["/usr/bin/security","find-generic-password","-s","heya-claude-oauth","-w"]` 和 `agent.fallbackSeat`（私密 codex 座位）。老板在这台 Mac 的终端里：

```sh
claude setup-token          # 浏览器里点授权，终端打印一年期令牌
heya claude-token set        # 粘贴令牌（不回显），写进登录钥匙串、记下到期日
heya claude-token status     # 看钥匙串里有没有、还剩几天
```

存好后 daemon 之后起的 Claude 会话都带上它，不用重启；Claude 正出故障的话马上会试一次。备用机接管前在那台也跑一次。到期前 14 天 heya 会提醒、Heya 挂黄条，`heya doctor` 那一项变红。

## 每日工作复盘

部署清单里和复盘有关的是 `review` 段、`work_review`（每天 05:00，`quiet`）和 `work_todo`（每 7 天 09:00）两条日程，以及 `agent.guard` 里的兜底规则。以下时刻均按配置的 `timezone`（example-mac-a 清单为 `Asia/Shanghai`，不一定是本机的时区）。

先确认到另一台 Mac 的 SSH 免交互可用：

```sh
ssh -o BatchMode=yes <host> true
```

ChatGPT 来源目前不收（部署清单里没有）。以后要收时，须在 chrome-use 连接的 Chrome 资料里登录 chatgpt.com，并保持窗口打开，然后在 `review.sources` 加 `{"name":"chatgpt","kind":"chatgpt"}`。`chromeUseBin` 默认 `/usr/local/bin/chrome-use`，可在该来源里指定其他绝对路径。先手动跑一次两个只读适配器（第二条用列表返回的对话 ID）：

```sh
/usr/local/bin/chrome-use site chatgpt/conversations --limit 100 --offset 0
/usr/local/bin/chrome-use site chatgpt/conversation <对话ID>
```

核实列表的 `id`、`updated`（ISO 字符串或秒），详情的 `messages` 及每条消息的 `role`、`text`、`created`、`end_turn`，也检查项目里的对话是否包含在列表中（未核实）。还需在 launchd 环境下确认 chrome-use 能连接该资料（未核实）。输出是私人工作记录，只在本机核对。

上线按「停止与升级」流程：停 daemon、备份、升级代码，在配置里加上部署清单的这几段（配置保持 0600），重启。过了 `review.at` 才启动的，daemon 会马上在后台起首轮补收（每个来源补 30 天，量大，可能要十几分钟到几十分钟，不挡消息和日程）。05:00 已过时 `work_review` 也会马上跑一次，这时补收多半还没完，它看到没有待复盘的日子就静默结束，第二天 05:00 才是第一次真正的复盘。想在重启前先看补收结果，也可以停机时手动跑 `heya review collect`（会拉长停机时间）。

补收完看每个来源收到了哪天、有没有失败类别：

```sh
heya review status --json
```

抽查一份摘要和一份存档：status 给出 review 目录，摘要在 `digests/<来源>/<日期>.md`，存档在 `archive/<来源>/<YYYY>/<MM>/<日期>.jsonl.zst`。heya 没有解压命令时，用 Node 26 的 `zlib.zstdDecompressSync` 读取，例如：

```sh
/opt/homebrew/bin/node --input-type=module -e 'import { readFileSync } from "node:fs"; import { zstdDecompressSync } from "node:zlib"; process.stdout.write(zstdDecompressSync(readFileSync(process.argv[1])))' <存档路径>
```

也可用 `zstd -dc <存档路径>`。确认存档中没有 `toolUseResult`、图片已替换，并确认另一台 Mac 上 `.heya-review-mirror` 目录权限是 0700（macOS 可用 `ssh <host> 'stat -f %Lp.heya-review-mirror'` 检查）。

第二天 05:00 看复盘；没变化不发消息，可看 `heya review status --json` 的 pending 是否清零。周一 09:00 看未收尾清单，首轮是 2026-10-26。

收集失败时从 `heya review status --json` 看失败类别；超过 `staleDays` 天没收上来，daemon 会在老板频道提醒（没配老板频道则私聊）。检查 SSH 和远端是否开机联网（收 ChatGPT 时还要看登录状态）。

## 源码版的上线目录

开发在 `~/code/ai/heya` 或各自的 worktree。后台入口是 `~/code/ai/heya-live`，它链接到 `~/code/ai/heya-releases/<sha>`。部署从 `heya-releases/repo.git` 准备包含依赖和清单的只读版本，核对两台的账本后原子换链接并请求空闲重启。清理保留最近五份和仍被引用或使用的版本。迁移先用旧部署流程上线支持版本目录的提交，再用新流程迁移。旧工作树保存在 `heya-live.legacy`，回滚到旧提交时恢复。两台 Mac 的源码上线流程见 [两台 Mac 上线](#两台-mac-上线)。

在 `heya-live` 根目录执行 `heya launchd render`，模板的 `ProgramArguments` 指向该目录的 `src/cli.ts`。把渲染出的新 plist 换上去用 `bin/launchd-safe reload <标签> ~/Library/LaunchAgents/<标签>.plist <新plist>`：它先卸下、等旧任务和进程都退干净，再装（launchd 拒绝时重试），装完核实；新的装不上就换回原 plist 再装回。不要手写 `launchctl bootout` 再 `bootstrap`：旧任务还没退干净时 launchd 报「5: Input/output error」，服务就此没有注册，KeepAlive 也拉不回来。有意停掉用 `launchd-safe stop`（记成 disabled，自动拉起会跳过），恢复用 `launchd-safe start`。

另一台 Mac 的 heya 服务意外没注册时，这台会经 ssh 把它装回（`src/computers/heal.ts`）：电脑列表里那台的状态拉取和它发来的请求都停了满 2 分钟（本机刚启动也从启动时算起），就 `ssh <主机> sh -s ensure-all`，把 `bin/launchd-safe` 从标准输入送过去，对那台 `~/Library/LaunchAgents` 里的 `ai.heya.daemon` / `ai.heya.peer-daemon` 执行 ensure：已注册、有意停用（disabled）、备用机接管中都不动。同一次掉线 10 分钟最多试一次，结果记在 daemon 日志的 `computer-heal`。ssh 主机来自 `computers.json` 里带 `peer` 的那条；对方的注册表里没有回来的那条时（只用来拉起、不派任务），写在对方 `<HEYA_HOME>/heal.json`：`{"computers":[{"computer":"<这台的设备 id 或名字>","host":"<那台 ssh 到这台的主机名>"}]}`。跨机托管设置也从当前 heya 源码目录取转发脚本。daemon 启动时检查版本目录的只读权限和 `uchg`，旧工作树继续检查 Git 状态。发现问题时写日志并告警。打包版和 Node 测试环境跳过该检查。Mac App 照旧用 `apps/desktop/scripts/update-local.sh`。

## 停止与升级

先按上文暂停 watchdog，再卸载服务并等待 `heya status --json` 显示 `running: false`，进程完全退出后再备份、升级。卸载失败时检查服务是否仍运行，不要继续复制活跃数据库。

```sh
launchctl bootout gui/$(id -u) ~/Library/LaunchAgents/ai.heya.daemon.plist
heya status --json
```

如果这次升级需要支持完整还原，在升级前等 daemon 停稳，再逐项确认可能被整理清理的供应商凭据在本机私有存储中有可读备份。

1. 用停机时的 `config.json` 列出 `providers` 的原始 ID，再把供应商清理日志中的待清理 ID 和账号配置引用的旧凭据位置补入清单。对照 `provider-sync.json` 记录可确认的 UID、已应用 `keyRev` 和指纹。无法确定会清理哪些条目时，按全部条目核对。
2. 逐个用本机钥匙串或私有凭据存储读出原引用，在同一私有存储中建立独立于活动条目的备份，按原 ID 和已应用世代登记备份引用。Mac 钥匙串服务默认为 `Heya API key`，若配置用了其他服务或旧钥匙串命令，按实际引用找。Windows 的引用对应 `HEYA_HOME/provider-keys/key-<id>.secret`。
3. 从备份引用逐项读回，在本机内存中与原值比较，并确认清单中每个原 ID 都能对应到正确世代。只记录备份引用和核对结果。读不到、读回不一致或无法核对原引用时，先补齐该项再开始需要完整还原的升级。密钥只经私有存储及其本机工具传递，避免出现在命令参数、终端输出或常规文件快照中。

记录旧代码版本、Node 路径和依赖版本，保留可恢复的旧代码与依赖。每日备份时刻会自动只保留最新 3 个手动备份目录（`backup.keepManual`），需要长期保留的备份请移出 `$HEYA_HOME/backups/`。备份 `state.db`、`heya.db`、`heya-archive.db`（有就带， 旧请求正文）及存在的 `-wal` / `-shm`，同时保留配置、供应商账本、已有的供应商迁移配置备份和旧 plist：

```sh
(
set -e
backup_dir="$HEYA_HOME/backups/$(date +%Y%m%d-%H%M%S)"
mkdir -p "$backup_dir"
chmod 700 "$HEYA_HOME/backups" "$backup_dir"
for db in state.db heya.db heya-archive.db; do
  [ "$db" = heya-archive.db ] && [ ! -f "$HEYA_HOME/$db" ] && continue
  cp -p "$HEYA_HOME/$db" "$backup_dir/$db"
  for suffix in -wal -shm; do
    if [ -f "$HEYA_HOME/$db$suffix" ]; then
      cp -p "$HEYA_HOME/$db$suffix" "$backup_dir/$db$suffix"
    fi
  done
done
cp -p "$HEYA_HOME/config.json" "$backup_dir/config.json"
for file in provider-sync.json config.json.pre-1290 config.json.pre-provider-sync config.json.pre-provider-identity provider-identity-cleanup.json; do
  if [ -f "$HEYA_HOME/$file" ]; then
    cp -p "$HEYA_HOME/$file" "$backup_dir/$file"
  fi
done
cp -p ~/Library/LaunchAgents/ai.heya.daemon.plist "$backup_dir/ai.heya.daemon.plist"
if [ -f ~/Library/LaunchAgents/ai.heya.hc.plist ]; then
  cp -p ~/Library/LaunchAgents/ai.heya.hc.plist "$backup_dir/ai.heya.hc.plist"
fi
)
```

确认复制全部成功且备份中有两库，再更新代码和对应的锁定依赖，运行类型检查和全量离线测试。重新执行安装部分的 render、lint，结束维护暂停后用 `launchd-safe ensure` 加载，检查状态、日志，并通过老板私聊确认旧数据能打开、未完成回复能续跑。

## 锁文件

`$HEYA_HOME/daemon.lock` 与 `daemon.lock.guard` 是单实例锁，**daemon 运行时禁止删除、移动或替换**这两个文件。daemon 停止后也无需手动清理它们。

## 回滚

**回滚前检查（第 2 期起）**：不论只换代码，还是连数据库一起恢复，都要在 bootout 并等待 daemon 完全退出后、换代码之前，确认 hook spool 目录 `$HEYA_HOME/agent/spool` 为空，且 `agent_requests` 没有 `sending`、`sent` 的在途轮次。以下两条只读检查都应无输出（spool 目录尚未创建也视为空）：

```sh
if [ -d "$HEYA_HOME/agent/spool" ]; then
  find "$HEYA_HOME/agent/spool" -mindepth 1 -maxdepth 1 -print
fi
sqlite3 -readonly "$HEYA_HOME/heya.db" "SELECT requestId, logical, status FROM agent_requests WHERE status IN ('sending', 'sent');"
```

只换代码、回到 （旧请求归档）之前的版本时，旧代码不认识 `heya-archive.db`，已归档的旧请求会读成空白：bootout 后、换代码前，先用当前代码把正文全部放回 `heya.db`：`PATH=/opt/homebrew/bin:$PATH HEYA_HOME="$HEYA_HOME" node scripts/unarchive-requests.ts`，应输出 `restored N` 且退出码 0（有归档库里找不到的会列出个数并以 1 退出，先查清再回滚）；再用 `sqlite3 -readonly "$HEYA_HOME/heya.db" "SELECT count(*) FROM agent_requests WHERE archivedAt IS NOT NULL;"` 确认为 0。

任何一项不满足，先用当前版本再启动一次 daemon，等 spool 处理完、在途那一轮收尾（被打断且 herdr 为 idle 或 done 的轮次满 60 秒可兜底；仍为 working 等状态则继续等），再 bootout、等待进程退出并重查。旧代码不认识 `interrupted`、`ended` 和 `agent_interrupts`：按被打断收尾后才到的 Stop、StopFailure 会被当成「不是 heya 发起的轮次」发给老板，尚未收尾的打断记录则会被忽略，因此回滚前必须先排空。

回退供应商整理这次升级的代码时，保留合并后的配置、供应商账本、数据库和本机密钥存储。兼容回滚版本 254d1f71 可以直接使用这些绑定和密钥。

如需恢复迁移前的供应商绑定，停机后按以下顺序恢复：

1. 另存升级后的配置、供应商账本、清理日志和数据库及 sidecar。核对停机备份之后发生的换钥和明确删除，先确定这些变更如何保留。配置备份可能早于此次升级，恢复以同一停机快照为准。
2. 通过本机私有凭据存储恢复原供应商 ID 下的密钥，并逐项验证可读。整理删除的重复凭据，在确认保留项仍是原凭据世代后，可用保留项恢复到旧 ID。无法确认世代时，从安全备份找回对应凭据，再继续恢复。
3. 恢复同一快照的供应商账本、数据库和关联清理日志。快照中没有供应商账本或清理日志时，移走升级后同名文件并留存。对每库先移走当前 `-wal` / `-shm`，再恢复快照中存在的同名文件。若快照里没有 `heya-archive.db`，保留现有归档库及对应日志。
4. 恢复同一快照的 `config.json`，复查旧绑定的凭据引用和数据库选择，再用旧代码、锁定依赖及对应 Node 启动。

从每日备份恢复须先在选定备份目录执行 `gunzip -c state.db.gz > state.db` 和 `gunzip -c heya.db.gz > heya.db`（有 `heya-archive.db.gz` 时再 `gunzip -c heya-archive.db.gz > heya-archive.db`；它存满 30 天的旧请求正文，缺了旧任务记录只显示「已归档」的提示），再按上述停机与 sidecar 清理步骤把这些库恢复到 `$HEYA_HOME`（`heya-archive.db` 同样先移走它当前的 `-wal` / `-shm`；备份里没有归档库时保留现有的）；旧版未压缩备份直接使用 `.db`。

恢复旧 plist（前提是其 Node 和仓库路径仍有效），或用旧版本重新 render；通过 `plutil -lint` 后结束维护暂停，再用 `bin/launchd-safe ensure <标签> <plist>` 加载。查看状态、日志并确认私聊可用。恢复升级前数据库会舍弃升级后产生的状态，可能重放已发送的回复；恢复前核对这段期间的消息与备份，保留升级后备份用于人工核查。

## 换电脑

清单是私有仓库里的 `machine.json`（见下面「私有配置」）：heya 靠的兄弟仓库（克隆地址、放哪、怎么装）、技能来源目录、不属于任何仓库的本机命令（能装的带安装命令，不能的带说明）、要在跑的常驻服务、钥匙串密钥各用什么命令取（`keychain[].command`，打印密钥到 stdout；`hint` 写取不到时先做什么，比如解锁密码库）、要有的命令、装不了的手动事项。改了配置用到新的仓库或密钥，同步补进清单。没有私有仓库时清单为空，只按 `config.json` 检查。

旧电脑：

```sh
heya migrate export ~/heya-migrate.tgz      # 两库 VACUUM INTO 快照 + 任务、附件、记录、配置；0600
bin/launchd-safe stop ai.heya.daemon       # 同一个 Discord 机器人不能两台一起跑
```

不带走：`backups/`、`trash/`、`logs/`、agent Chrome 的浏览器配置 `agent-chrome/profile*`（几个 GB，登录态换机也用不了，到新电脑重新登录；守护脚本照带）、`config.json.bak-*` 这些旧副本、锁文件和 socket。包里有对话记录和工具输出，可能含密钥，只经自己的设备传（AirDrop、移动硬盘），别放网盘。

新电脑（先装 Homebrew、node、gh 并 `gh auth login`，解锁清单里取密钥要用的密码库）：

```sh
gh repo clone <你的 heya 仓库> ~/code/ai/heya && cd ~/code/ai/heya && npm ci
gh repo clone <你的私有仓库> <config.json 的 private 写的位置>
HEYA_NODE=/opt/homebrew/bin/node bin/heya setup --dry-run --from ~/heya-migrate.tgz   # 先看要做什么
HEYA_NODE=/opt/homebrew/bin/node bin/heya setup --from ~/heya-migrate.tgz --start
bin/heya doctor                              # 逐项看还缺什么，每项带修法
```

`setup` 每步都可重跑：缺的仓库才克隆（GitHub 上的用 `gh repo clone`，跟着 `gh auth login` 选的协议走，不用配 ssh 密钥），`provides` 缺了才跑安装命令；清单 `tools` 里带安装命令的缺了就在家目录跑；`agent.skills` 里缺的技能，从 `skillSources` 里第一个有 `<名>/SKILL.md` 的目录软链到 `~/.claude/skills`；导入只往空的 `HEYA_HOME` 里导，已有 `heya.db` 或 `config.json` 就拒绝；用户名或家目录换了，配置里的绝对路径和钥匙串账号改成这台的，旧值记在 `migrated-from.json`；钥匙串缺的条目跑清单里它的 `command` 取，经 `security -i` 的标准输入写入（密钥不进任何进程参数、不打印）；LaunchAgent 按 `heya launchd render` 的结果写入，`--start` 才 bootstrap。最后跑一遍 doctor。只看不改：`--dry-run`，和 `doctor` 一样可以在 heya 会话里跑；其余只能老板在终端跑。

doctor 查：Node 版本、`config.json` 校验、私有仓库在不在（配了 `private` 时）、`heya.db`、清单里的命令在 launchd PATH 上、清单仓库和它们装出来的文件、配置里写到的家目录下的每个文件（状态目录和 `~/.cache` 除外）、`agent.skills` 在 `~/.claude/skills`（缺了说从哪个来源链）、清单 `services` 的常驻服务已加载（只查，不装，给重建说明）、配置读的钥匙串条目（不带 `-w`，不读出密钥）、LaunchAgent 和渲染结果一致且已加载。退出码 0 表示全部正常。

技能和通用工具的装法因老板而异，写进私有仓库的清单或它的说明里。

## 私有配置

老板自己的东西不进 heya 仓库，放在老板的私有仓库里（确定，学 *-use 全家桶的公开核心 + 私有 overlay）：

- 完整的 `config.json` 正本：模型、工具清单、`agent.instructions`（接在人设末尾的「老板的补充说明」：称呼、旧名、机器名、私人技能）、`agent.guard.rules`（老板自己工具的守卫规则，可带固定 `id`，如 `mail-send`，审批卡和日志里用它）、座位、定时。
- `machine.json`：换电脑清单（上一节）。
- 冷备脚本、LaunchAgent 之类只属于这位老板的运维脚本，以及核对这份配置的测试（读 heya 的代码跑，heya 改了接口时一起跑）。

`config.json` 的 `private`（绝对路径或 `~/` 开头）或环境变量 `HEYA_PRIVATE` 指向私有仓库，`heya doctor`、`heya setup` 从那里读清单；daemon 运行时不读私有仓库，配置都已在 `config.json` 里。改配置在私有仓库里改、提交，再装到 `$HEYA_HOME/config.json` 并重启 daemon；不要只改线上那份。

## 备份与架构巡检

每日清理顺带整理状态目录（每天一次，`tidyDate`）：结束满 7 天的会话的 `agent/claude-settings-<编号>.json` 删掉（每次起会话都会重写，重启也不缺）；根目录手动留的 `config.json.bak-*`、`config.before-*` 只留最新 5 份，更早的挪进 `config-history/`，不删。`trash/` 是会话 rm 的回收站，按它自己的 30 天、20 GB 滚动，不归这里管。

备份由两库各自执行 `VACUUM INTO` 后流式 gzip；`backup.everyDays` 默认 1（1–30），example-mac-a 为每 3 天 04:00、保留 5 份。按配置时区日历日期计算间隔，90 天清理仍每天执行。完整旧版 `.db` 备份仍参与轮转和 status。备份接受两库之间几秒的时间差，不暂停入站、定时任务、outbox 或审批写入。

2026-10-15 老板关闭定时巡检，部署配置不再含巡检日程，`arch_review` 仅用户要求时调用。`schedules` 只有每日 22:30 的记忆整理 `memory_digest`，回复发老板私聊。

`bin/heya-outer arch-review <repo>` 只接受 `HEYA_OUTER_REPOS` 列出的仓库名，以 0600 临时文件传入模板，调用只读 aiw 并透传输出与退出码，成败都删除临时文件。巡检直接输出最多 5 条纯文本提案，允许重复提案。工具层负责脱敏与截断。

## 备用机（冷备）

两台 Mac 互为冷备时，手动接管、交还，不做自动接管（两台之间断网会被当成停电，两边同时回 Discord、记录分叉。，，决定 79、84）。同步、接管、交还的脚本只属于这位老板的两台电脑，放在私有仓库里，装成 `~/.local/bin/heya-standby`；步骤写在私有仓库的说明里。

**升级 Agent 名录后的同步顺序**：example-mac-a 和 example-mac-b 必须都换到含  的版本，并各自成功启动过一次，之后才能互相同步 `heya.db`。新代码在切换完成的库里删掉 `seat_roles`、`seat_models` 和 `team_policy` 的 `fallback`/`fallbackOwned`/`migrated` 列；旧代码读同一份库会抛错（`team/policy.ts` 读 `fallback`），派单全停。新版开过的库不能再给旧版用；`backup/heya.pre-agents.db` 只是切换前的备份，不含切换后的数据。发现一台还是旧版就先停下同步，把那台升级并启动成功一次再继续。

heya 侧相关入口：

- `$HEYA_HOME/standby.json` 让 daemon 在另一台接管时不启动（`src/daemon/standby.ts`）：`{"host":"<另一台的 ssh 名>","marker":"<那台家目录下的接管标记>","stop":[<让位时停的 LaunchAgent>],"start":[<让位时起的 LaunchAgent，plist 在 ~/.heya-standby/launchd/>],"unless":"<本机家目录下表示已接回的标记>"}`。启动前 ssh 看标记，在就记下 `$HEYA_HOME/standby.yielded` 并退出 0。launchd 和本机 watchdog 尊重退出码 0。任务已卸载时，本机和跨机自愈也尊重让位记录。交还脚本对已注册的 daemon 执行 `launchctl kickstart -k`。daemon 未注册时，脚本的 `lsafe load` 调用单标签 `launchd-safe ensure`，清除让位记录后按常规流程注册。daemon 正常启动时，确认无需让位后也会清除让位记录。同步也要排除让位记录。连不上照常启动；正常退出后 20 秒内的重启（`heya daemon restart`、换引擎）先照常启动、在后台看标记，标记在就照样让位并退出 0，省下每次重启约 1 秒的 ssh（`$HEYA_HOME/daemon-stopped-at` 只读一次；让位或带退出码的退出不写它，所以让位后的下一次启动照旧先看标记；后台查到标记时还没装好信号处理就直接退出 0）；本机有 `unless` 标记时不看那台的标记。它不在 plist 里，重装 launchd 不影响；同步时要排除它。常驻中转进程 `ai.heya.relay`也要在让位时停：主机的 `standby.json` 的 `stop` 里加上 `ai.heya.relay`；它自己启动时、被中转顶掉时也看这个标记，在就让位、退出 0。交还时 daemon 起来后会把它重新加载。备用机上跑的是 `ai.heya.standby-daemon`，不装常驻进程，daemon 自己连中转。
- Heya Mac 设置页「Macs」分页（原「Main Mac」）读本机 `~/.local/bin/heya-standby status --json`，显示哪台是主机，「设成主机」跑本机的 `heya-standby takeover`；不经 heya，heya 停着也能用。没装这个脚本时显示看不了。
- 同一分页的「小浣熊账号池」读本机 `~/.local/bin/xhz-pool status`（链到 sample-exercises 的 `bin/xhz-pool-switch.py`），显示账号池在哪台、能不能用、本机留的账号是几时拷的；没有常驻池子的那台可以「改用这台」（跑 `local`）和「切回」（跑 `remote`）。同样不经 heya；没装脚本就不显示。

## App 入口

以下模板只含占位符。App 需要分身模式；daemon 只监听回环地址，公网入口使用 cloudflared 专用隧道。

### cloudflared 专用隧道

```sh
cloudflared tunnel create <名字>
cloudflared tunnel route dns <名字> <主机名>
```

cloudflared 的登录证书必须对应主机名所在的域名，否则 DNS 记录会加到别的域名下面。把新隧道的凭据备份进 Bitwarden。

cloudflared 配置模板（路径均替换为绝对路径）：

```yaml
tunnel: <隧道 ID>
credentials-file: <隧道凭据绝对路径>
no-autoupdate: true
ingress:
  - hostname: <主机名>
    service: http://127.0.0.1:<app.port>
  - service: http_status:404
```

launchd 模板，保存到 `~/Library/LaunchAgents/<launchd 标签>.plist`。先创建 `~/Library/Logs`；plist 不展开 `~`，日志路径占位符应填这个目录的绝对路径。XML 中的占位符替换后再 lint、加载：

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>&lt;launchd 标签&gt;</string>
  <key>ProgramArguments</key><array>
    <string>&lt;cloudflared 绝对路径&gt;</string>
    <string>--no-autoupdate</string>
    <string>--config</string><string>&lt;隧道配置绝对路径&gt;</string>
    <string>tunnel</string><string>run</string>
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>StandardOutPath</key><string>&lt;用户主目录&gt;/Library/Logs/&lt;日志名&gt;.out.log</string>
  <key>StandardErrorPath</key><string>&lt;用户主目录&gt;/Library/Logs/&lt;日志名&gt;.err.log</string>
</dict></plist>
```

### Cloudflare Access

创建 Self-hosted 应用覆盖 `<主机名>`，创建 service token，并在 Service Auth 策略里包含它；不加 Allow 策略。token 存进 Bitwarden，ID 和 secret 在本机分别存钥匙串：

```sh
security add-generic-password -U -s <client ID 服务名> -a <账户> -w
security add-generic-password -U -s <client secret 服务名> -a <账户> -w
```

交互输入对应值，不把值写进命令、日志或仓库。登录钥匙串须解锁并授权实际 Node 可执行文件读取。

### app 配置段示例

`app` 段：端口、`publicUrl`（真实主机名）、Access token 从登录钥匙串读的命令、可选的 NotifyHub 提醒。真实主机名、收件人 key 只进老板的私有配置，不进 heya 仓库；示例里用 `app-hostname.invalid` 这类永远解析不到的占位，忘了换时配对直接失败，Access token 不会发到别处。

手工配置时，合入 `$HEYA_HOME/config.json`（`<端口整数>` 替换为 1024–65535 的整数）：

```json
{
  "app": {
    "port": <端口整数>,
    "publicUrl": "https://<主机名>",
    "access": {
      "clientIdCommand": ["/usr/bin/security", "find-generic-password", "-w", "-s", "<client ID 服务名>"],
      "clientSecretCommand": ["/usr/bin/security", "find-generic-password", "-w", "-s", "<client secret 服务名>"]
    }
  }
}
```

### Bark 提醒（可选）

App 不在前台时，审批、提问和计划确认经 NotifyHub 发 Bark 提醒。在 `app` 配置段里加 `notify`（以下均为占位符，收件人 key 只存线上配置）：

```json
{
  "app": {
    "notify": {
      "url": "http://127.0.0.1:8610/api/events",
      "recipients": ["<手机一收件人 key>", "<手机二收件人 key>"],
      "source": "heya"
    }
  }
}
```

在 NotifyHub 主机运行 `$HOME/.local/bin/notify-admin --actor heya recipients --limit 100`，按返回的姓名核对老板并取其 `key`（不是 Bark 设备 key）；再用 `recipient <key>` 查看详情，确认接收人启用且 Bark 渠道已启用绑定。先在 NotifyHub 加入 `heya` 来源；每个收件人都要有来源 `heya`、类型 `heya.*` 的订阅，否则可能返回 202 却不投递。管理界面不展示内部 recipient_key，不要从界面猜值。不要把命令输出、真实 key 或配置提交到仓库。

`url` 仅接受 127.0.0.1 或::1 的 HTTP 地址，不接受域名、凭据、查询串或片段。未配置 `notify` 时不发送。`source` 的校验保持不变；示例使用 `heya`。`recipients` 必填，1–5 个不同的 key，旧字段 `recipient` 报配置错误。

事件使用 canonical message，`audience.recipient_keys` 包含全部配置收件人，一个事件只发一次请求，并指定 `channels: ["bark"]`。提醒只放标题和一句脱敏摘要：审批「heya 等你批准：<label>」（无 label 用 summary，均无则省略冒号和后文），提问「heya 有个问题等你回答」，计划「heya 有个计划等你确认」。不放命令全文、参数或问题原文。NotifyHub 按来源、event_key 等去重；heya 不重试。真机需另验通知点击的 `heya://` 跳转（见 App API 合同）。

### 启动顺序与上线验证

先启动 daemon，确认 App 通道在 `127.0.0.1:<app.port>` 监听，再加载 cloudflared 的 LaunchAgent。

- 不带 token 请求公网入口，被 Access 挡住（403 或跳登录页）。
- 带 token、不带 heya 签名请求 `/api/me`，由 heya 拒绝（401）；daemon 启动保护期结束后验证。
- 手机登录 Heya 账号（ 起手机不再用配对码，`heya app pair` 只给本机 Mac App），确认发消息和 SSE 都可用。
- 配了 `notify` 时：App 切到后台，让分身发起一个审批，确认手机收到 Bark，点开直接跳到那张卡片；App 在前台时不收到提醒。

### Heya 中转（和 Cloudflare 隧道并行）

中转服务另行部署，部署步骤见中转服务的 `docs/deploy.md`。heya 这边：

1. `heya app relay`：生成 `~/.heya/relay.json`（只生成一次），打印要加进中转账号文件的一项（只有哈希）和主机 ID。
2. 把那一项合进中转的账号文件（中转几秒内自动重读）。
3. 线上配置的 `app` 段加 `"relay": {"url": "wss://<中转主机名>"}`（可选 `"name"`，默认取本机名），按上面的流程重启 daemon，日志出现 `relay: connected as <主机 ID 前 6 位>`。
4. 本机配对的 Mac 上的 Heya 自己经 `GET /api/relay` 取到中转信息，设置里可以改走中转（手机走 Heya 账号的 v2 中转，不用这一项）。

回滚：配置里去掉 `app.relay` 重启 daemon，Heya 切回「原路」。`relay.json` 留着，下次接上主机 ID 不变、手机不用重配。

### Access token 轮换

后台新建 token 并加进 Service Auth 策略 → 更新 Bitwarden 和本机钥匙串 → 每台设备重新配对 → 删除旧 token。

### 回滚

停 cloudflared（卸载它的 LaunchAgent）→ 去掉 `app` 配置段 → 重启 daemon。App 停用，Discord 继续作为入口。

## Heya 朋友版的签名和公证

朋友版由 `apps/desktop/scripts/build-dist.sh` 打包、`publish-dist.sh` 发布（设计见 `docs/design/app.md`「Heya 朋友版」）。打包的这台 Mac 要有：

- 私有适配器仓库默认位于 `~/code/ai/sample-provider-config`，放在其他位置时用 `AGENT_USE_PRIVATE_REPO` 指向该仓库。
- 登录钥匙串里的「Developer ID Application」证书和私钥（`security find-identity -v -p codesigning` 能看到）。脚本默认取第一张；`HEYA_DIST_SIGN` 指定别的。第一次用 `codesign` 签时 macOS 会问能不能用这把私钥，点「始终允许」，以后不再问。
- 公证用的 App Store Connect API 密钥：`~/.appstoreconnect/heya.env`（0600）写 `ASC_KEY_ID`、`ASC_ISSUER_ID`、`ASC_KEY_PATH`（`.p8` 私钥的路径），`HEYA_NOTARY_ENV` 可换文件。脚本第一次运行时（钥匙串里还没有 notarytool 配置 `heya-notary`，`HEYA_NOTARY_PROFILE` 可换名）在子 shell 里读它，跑一次 `xcrun notarytool store-credentials heya-notary` 存进登录钥匙串，之后公证只用 `--keychain-profile`，密钥不再出现在命令行上；值不打印，这个文件和私钥不进任何仓库。
- 更新签名私钥 `~/.config/heya/update-keys/mygo-update.key`（Ed25519，和以前一样）。没有它也能打包，只是不出发布目录。

打包时 App、里面的每个程序（引擎的 Node）都用 Developer ID 签名、开 hardened runtime，Node 带 `apps/desktop/node.entitlements`；dmg 也签名，整个送苹果公证（`notarytool submit`，再按提交号 `wait`，一般几分钟；断网就隔一会儿接着等，总共等 `HEYA_NOTARY_WAIT` 秒、默认 3 小时，到时说清是苹果还在处理还是 notarytool 出错），过了把票据钉到 dmg 和 App 上（钉不上隔 30 秒重试，最多 5 次），再用 `spctl` 按朋友那边的方式核一遍。公证没过脚本会列出苹果说的每个问题并停下。朋友下载后双击打开，只会看到 macOS 问一次「是否打开从互联网下载的 App」，不用再去「隐私与安全性」点「仍要打开」。

核对一个包：

```
codesign --verify --deep --strict --verbose=2 Heya.app
spctl -a -t exec -vv Heya.app        # accepted / source=Notarized Developer ID
xcrun stapler validate Heya-<版本>.dmg
```

`HEYA_DIST_SIGN=-` 打临时签名的试用包（凭据存文件，`HEYA_NOTARIZE=0` 跳过公证）：都不出发布目录，`publish-dist.sh` 也只发公证过的 dmg。
