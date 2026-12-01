# 合入排队（第 5 件）选定设计：甲 中心化队列（example-mac-a 上 ai.heya.merge）
选甲不选乙的理由：今天三类问题（推送被抢、依赖本机独有提交、主线稳定失败）根子在「多方各自推送」和「环境不统一」，甲从结构上去掉；乙只是把抢推送换成抢租约，两台基线不一致，且要么每次推送弹卡、要么在守卫上开白名单。甲复用 deploy 的 LaunchAgent、锁、ssh 提交与轮询、门槛、报告。example-mac-a 单点可接受（本就是部署编排机，停机可退回手动推）。
吸收乙的长处：补丁与触及区域未变时的轻量重跑；冲突回给发起任务自己变基。

入口：heya merge [<分支|worktree>] [--from <任务>] [--no-wait] [--json]；heya merge status [id]。默认当前 worktree HEAD。
干净检出：先把分支推到 refs/heads/merge/<任务>-<n>（新分支不需审批，repository-guard gitPushDisposition），测试只在专用克隆 ~/.heya/merge-repo 里跑（只从 origin 拉，不共享本机对象库——check.ts 的 withWorktree 共享对象库，守不住 e2bdff51 那类问题）。
门槛与基线：从 runCheck 拆出 runGates（失败不中断，解析 TAP not ok 得失败集合；runCheck 建在它上面行为不变）；新增 test_results(commit,gates,failures_json,at) 缓存 main 的失败集合作基线；主线失败须复跑确认，新增失败按出现次数减去基线次数，再复跑对应门槛。报告同时列出首跑失败、复跑恢复的项目。测试范围用全量 scripts/test.mjs（gatesFor 拦不住「改产品顺序没改测试」）；全量超 15 分钟就退回 gatesFor + 每晚全量。
数据：merges(id,branch,head,base,result,status,task,host,detail,created,updated)，状态：排队/同步/测试/推送/已合入/冲突/新增失败/超时；步骤表照 deploy_steps。
服务：照 ai.heya.deploy 做 LaunchAgent（RunAtLoad=false，launchd-safe 装）；example-mac-a 插行+kickstart；example-mac-b 经 ssh example-mac-a heya merge --submit-only 提交再轮询。一次一单，独立 merge.lock，与 deploy 锁互不包含，共用「测试位」信号量。deploy 拿锁后才解析 origin/main，自然带上新合入。
跟上主线：专用克隆 fetch + rebase origin/main；冲突 rebase --abort，状态「冲突」，带冲突文件列表回发起任务。
推送：git push --force-with-lease=main:<base> origin <result>:main，只快进；main 被动过（有人绕过队列）就重排队首重来一次，第二次失败告警。批处理先不做。
回报：结果写进发起任务（--from），失败照 report.ts alertRollback 告警（老板已定手机不推送 ，只进要事和 Mac 通知）；连续基线失败提醒「主线有 N 个稳定失败」。
审批：提交只使用老板批准的合入卡，许可由发起机 daemon 发出，绑定仓库、工作树、分支、提交号与 patch-id。变基无冲突且 patch-id 不变不再弹卡，变了要重批。「评审过的不是这一版」照旧在提交时比对（hook-cli.ts act 加 merge）。
失败超时：每道门槛 20 分钟，每单占用测试位的执行时间累计最多 60 分钟，等位另设 60 分钟上限。部署等位上限为 70 分钟，已等位的部署优先于重排合入。服务重启时中间状态重置为排队。
分步：1 拆 runGates + test_results + 基线对照（验收：已知失败放基线只拦新增；偶发失败重跑放行）；2 专用克隆 + heya merge --local（同步+测试不推；验收：引用本机独有提交的测试必挂、冲突列文件）；3 ai.heya.merge 服务（验收：两台同时提交 5 单全部依次合入无一次被拒，冲突单回到发起任务）；4 规则与守卫（agent-notes.md 第 8 行改为 heya merge；docs/spec/dispatch.md 补合入流程；lessons.ts 拦直接 git push origin HEAD:main 提示改用 heya merge，保留 HEYA_LESSON_OK 应急；审批卡改到提交时；验收：直接推 main 被拦、heya merge 全程一张卡）。
关键文件：src/deploy/check.ts、cli.ts、lock.ts、src/agent/repository-guard.ts、lessons.ts、docs/agent-notes.md、docs/spec/dispatch.md。

## 第 1、2 步的本机入口

- `heya merge --local [<分支|worktree>]` 默认提交当前 HEAD，只读取已提交内容。临时远端分支用来源分支名（分离 HEAD 时用来源目录名）与随机数字标识。发起仓库的 origin 推送、拉取地址须一致。每单在 `$HEYA_HOME/merge-repo` 下使用一份独立克隆，结束时清理，收到 SIGINT 或 SIGTERM 时先终止测试进程组。下一单取得合入锁后清理遗留的 `check-*` 目录。第 1、2 步保留中转分支，供定位本单输入。
- 对固定的 origin/main 提交及变基候选分别校验。主线缓存放在 `heya.db`，按提交、门槛配置和实际 Node、Go 版本标识，有效期 24 小时。合入校验从各版本的 `package.json` 拆开 typecheck 的各步，部署沿用整条命令。Node TAP 用测试文件与完整用例名标识，复跑只选对应测试文件。Go 用包名区分测试结果和构建失败，并执行其他包的测试。诊断忽略行列号并保留次数。主线和候选在同一门槛、包或文件整体失败时，报告无法比对并要求人工检查。安装、超时和报告解析错误直接报错。
- 本机入口执行全量 Node 测试、typecheck 和 Go 门槛，单门槛超时上报失败。夜间调度及全量耗时后的降级策略随服务阶段接入。冲突退出前中止变基并报告文件，成功报告含主线与变基提交号。
- `scripts.typecheck` 只支持用 `&&` 连接 `tsc`（可带纯字母的长标志，例如 `--noEmit`）和 `node <脚本路径>`（单一路径，无引号或参数，扩展名为 `.ts`、`.js`、`.mjs` 或 `.cjs`）。候选执行主线和候选各自拆分得到的门槛并集。检查脚本或 TypeScript 编译器崩溃时，整个诊断门槛记为整体失败。

## 第 3 步的中转分支清理策略

队列服务在确认合入完成后删除该单的远端 `refs/heads/merge/*` 中转分支。失败单从进入失败终态起保留 7 天，超过 7 天后由服务清理。清理前核对分支仍指向该单记录的提交。排队或执行中的单保留其分支。

## 第 3 步的安装与恢复

`heya setup` 在配置 `deploy.peer` 的编排机生成部署和合入模板，配合 `--start` 用 `launchd-safe` 注册。跨机托管设置发现远端主实例是编排机时，也用远端主实例已安装模板中的 Node，在远端上线检出生成并注册这两个模板。已加载的模板内容变化时通过 launchd-safe 重新加载。合入或部署 worker 有 PID，或部署锁、合入锁、共享测试位被占用时，拒绝替换队列模板，等任务结束后重新运行 setup 或 reload。命令行可单独用 `heya launchd render merge --checkout <上线目录>` 生成合入模板。

发起方取得许可后推中转分支并提交分支名、固定提交号和可选任务号，编排机从自身配置的 origin 拉取。旧布局从线上工作树读 origin，迁移后从版本目录旁的 `heya-releases/repo.git` 读 origin。SSH 和 LaunchAgent 都经 `heya-live` 稳定路径启动。队列目录的标记在终态后清掉，确保服务退出与新提交撞在一起时仍可唤醒。执行中断的单恢复为排队。推送期间遇到错误时，用独立限时的只读查询核实当前主线是否包含已记录的候选，核实已包含则按合入成功结算。本机校验和服务使用各自的锁与克隆目录。任务回报通过已有任务入队接口送给发起任务，并注明系统通知不构成新的授权。已关闭的任务视为回报完成。完成回报后，失败另写要事并发 Mac 通知，每单最多尝试一次。

若一次全量 Node 门槛运行超过 15 分钟，后续合入按 `gatesFor` 选测试文件，并始终检查候选新增的测试文件。若全量 Node 门槛达到单门槛超时，当前单释放测试位，以聚焦门槛重新排队一次，沿用本单剩余执行和等位时间。聚焦重排单独计数并在回报注明。聚焦门槛超时按超时结算。编排机本地时间 03:00 唤醒同一服务，队列空闲时用专用克隆核实主线全量基线。该唤醒也负责清理超过保留期的中转分支。

## 上线记录

- 2026-11-30：第 1–3 步随部署 （31196a5f）上线两台；example-mac-a 用 `heya launchd render merge` 生成模板、`launchd-safe ensure` 注册 `ai.heya.merge`。试运行只作可选入口，不拦直接推 main（第 4 步另行决定）。首次实测从 example-mac-b 同时提交两单文档改动，验证排队串行、跟上 main、门槛对照和只快进推送。
- 2026-11-30：第 4 步（#1383）随部署 #52（1c97b80f）上线两台。实测任务会话直接 `git push origin HEAD:main` 被拦并提示改用 `heya merge`；本条记录本身经 `heya merge` 出一张卡、批准后排队合入。任务守卫识别默认分支推送并引导使用 `heya merge`，应急命令沿用推送审批。发起机 daemon 发出一次性许可，绑定目标仓库、提交号和 patch-id。队列每次变基后对照批准的 patch-id，旧待处理单缺少绑定或补丁变化时要重批。两台的合入提交协议需随本步一起更新。

默认分支推送按实际推送地址与默认分支判断。地址与编排机合入仓库一致时，任务须用合入队列。任务向其他仓库默认分支推送，或无法确认目的地时，走原推送审批。非任务会话沿用原推送规则及已验证私库的免审批。计算 patch-id 前核对 origin 的最新 main，使用同源主线与候选的共同祖先生成补丁。patch-id 包含 diff 的上下文行，邻近改动也可能要求重批。

出审批卡时先用 `git ls-remote` 核实 origin 的主线提交，本机缺对象时执行 `git fetch`，由此计算 patch-id。推送中转分支在批准后进行。发起端按进程缓存已验证的编排机仓库标识 10 分钟，查询失败缓存 30 秒。仓库查询和 v2 状态接口遇到旧编排机的用法错误时，提示先用 `heya deploy` 同步版本。


提交入口在推送中转分支前向本机 daemon 取一次性许可。守卫能识别独立执行的合入命令时，CLI 凭有效会话令牌取回对应版本已批准的许可。任务会话可直接运行 `heya merge`，也可用 `cd <目录> && heya merge`。目录须为单个字面参数，命令可加字面的 `PATH` 和 `HEYA_HOME` 前缀。守卫按切换后的实际目录解析工作树及可执行文件，裸名按命令指定或钩子进程传来的 PATH 查找。找不到可执行文件时在出卡前拒绝。任务会话中的其他包装写法无法在 CLI 新建审批卡。普通终端与无效令牌沿用现有审批及身份检查。拒绝、超时或断连均停止提交。审批卡展示发起任务（如可识别）和工作树目录。状态查询和本机校验沿用原入口。

跨机激活队列时，编排机向已配置的发起机 daemon 回查该中转 ref、仓库、提交、补丁和任务的许可。相同中转 ref 的 SSH 重试沿用同一队列项。该机制防止误用 CLI 或任务命令。能够读取或修改同一用户的本机 daemon 数据、代码或凭据的程序超出防护范围。
