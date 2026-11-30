# 事件分流

## 事件分流

设计见 `docs/design/triage.md`。daemon 内 `src/triage/` 轮询老板名下 GitHub 仓库的新 issue/PR（搜索接口）和 CI 失败（近 7 天活跃仓库，每轮每仓库最近 20 条失败 run，以 `updated_at` 为事件时间），事件按稳定键落 `triage_events` 去重；规则闸在 Jev 之前决定能否自动动手（只限老板名下私有非 fork 仓库，老板自己写的默认不分流），Jev（TypeSafe `/systemone`）只做四选一分类；修复/评审开普通任务，回复、关闭、合并、发评审一律经 `triage:` 提议卡由用户批准后由 `src/triage/proposals.ts` 唯一出口执行。配置节 `triage` 缺省不起。只有当前值班电脑轮询与落地，其他电脑继续结算本机已有的提议。

`src/triage/` 按来源、分类、策略、任务、提议、轮询、组装和 CLI 分模块。存储由 `src/store/triage.ts` 管理，包含 `triage_events`、`triage_cursors`、`triage_jev_calls`、`triage_proposals` 与 `triage_publish_steps`。轮询失败保留游标，事务内提交新事件与最后成功轮询的起点。CI 最新一次重跑未完成时等一分钟复查，最新一次成功才标记 superseded。开单先独立提交领取，再原子提交任务与结果。准备或写入事务失败退回 classified，间隔 1 和 5 分钟，三次后出卡。获批开单等待暂停解除或配额恢复时，每分钟最多检查一次，并先查本机状态再读 GitHub。GitHub 发布前验证批准摘要、仓库范围、对象状态及正文，分步记账。gh 非零退出记 failed 并出脱敏说明卡。结果未知进入 uncertain，从一分钟起指数退避对账，确证未执行且原批准和范围、目标仍匹配时最多续做一次。审批卡复用现有「等你」与任务页。内置 GitHub 写守卫只加给 `triage_events.taskId` 对应的分流任务会话，跨电脑执行时携带该任务的规则。

`triage.enabled` 缺省不启动。启用后指定 `github.owner`，可配置仓库作者覆盖、搜索及 CI 周期、Jev 超时和置信阈值、任务和卡配额及 `cwdRoot`。默认每小时/天开 3/10 单，每仓库 1/4 单，每小时 6 张卡、120 次 Jev，单仓库突发窗口 10 分钟 5 件，卡有效期 168 小时。按 `config.timezone` 计算日配额。CLI 为 `heya triage status|log|pause|resume|try|poll|propose|duty`。GitHub 次级限流遵守 Retry-After，鉴权失败 30 分钟后重试。Jev 鉴权熔断持久化，30 分钟后探测一次，成功复位。两类重试时间可在 status 查看。日志在 `$HEYA_HOME/logs/triage.jsonl`。

`src/triage/duty.ts` 和 `duty-peer.ts` 按值班电脑 ID 和单调 epoch 控制轮询、签名镜像和手动交接。初始电脑名由 `triage.duty.default` 配置。新机等完整交接后接续游标。交接和镜像都使用对端的领取和完成摘要覆盖本地未处理的同键事件，保留本地已完成结果。旧机失联超过 `triage.duty.staleMinutes`（默认 120）时，其余电脑可在「等你」询问老板是否从镜像接班。任务沿现有放置逻辑执行。

离线验收在 `test/triage-duty.test.ts` 和 `test/triage-flow.test.ts`，使用假 GitHub、假 Jev、临时 SQLite 库和正式任务创建事务。默认守卫规则与现有审批、飞书测试一起验收。
