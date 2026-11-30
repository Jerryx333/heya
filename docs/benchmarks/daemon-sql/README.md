# daemon SQLite 空闲基准（2026-10-30）

运行：`PATH=/opt/homebrew/bin:$PATH node scripts/bench-daemon-idle.mjs`。
数据只代表离线比较，不能直接推算线上 15–16% CPU 会降到多少。

同一脚本、同一确定性数据，实际等待 60 秒；setup 不计时，不预热。
300 会话（299 已结束）、1200 已回答请求、600 对话事件、200 任务（12 idle，188 最近关闭）、300 定时记录、1 设备、1 个已收到昨天记录的 review 来源。
每秒实际 router.poke/drain、ReviewRunner.tick、scheduleRuns、deliverAgentSchedules、outbox due/dueEdits；每 500ms 实际 AppChannel.push，每秒 checkDevices。App 私有入口仅在脚本里直接调用，假 hub/SSE 对象替代传输，不起服务器、不访问真实 HEYA_HOME、不发请求或启动子进程。taskData 回调与 daemon 相同。
未模拟每日备份/清理、真实 herdr、Discord、终端读取、SSE 心跳（无 Store 查询）、OwnerSessions 文件读取或模型；无 queued/in-flight 工作。

| 指标 | 改前（main） | 只加语句缓存（7cb5c16） | 再加索引（187a7de） |
| --- | ---: | ---: | ---: |
| CPU 合计 ms / 60 s | 4691 | 3207 | 1296 |
| 平均单核占用 | 7.8% | 5.3% | 2.2% |
| prepare 次数 | 79744 | 82 | 82 |
| latestAppTaskReport ms（24000 次） | 6732 | 2516 | 504 |

Node v26.12.1，2026-10-30 在老板的 Mac 上各跑一次；当时机器负载很高（load average 数百），绝对值偏大，三组之间的比例可信。

加索引之后最热的是 latestAppTaskReport（504 ms）、agentTasksSince（165 ms，120 次）、agentTask（113 ms）。脚本输出的 JSON 里有按方法、按语句的完整统计。

SQL 统计在 db.prepare 返回值上插桩，统计 get/all/run/iterate；iterate 的耗时只包括迭代器创建，不含后续 next，因此该查询真正的扫描/排序耗时要看 latestAppTaskReport 方法总时间。setup 阶段已缓存的语句不经过此 SQL 插桩；方法调用分布及 CPU 总计包含全部测量窗口工作。

每 500ms 全量重算 App 任务和队列是后续可优化的热点。本次不减刷新：视图依赖时间（审批过期）、内存进度和其它进程写库，仅按本连接写入版本跳过会漏更新。status 的只读连接查询、session 的结束/上下文生成查询不是此空闲基准热点，保持原样；ReviewRunner 每秒的存在性查询仅 60 次编译，保留为后续小项（after 的 82 次编译包含它）。

验收：指定的五文件 47 项通过；追加 agent-router/app-tasks/app-digest 合计 71 项通过、1 项因监听 127.0.0.1 被沙箱 EPERM 拒绝。类型检查未启动：本地无 node_modules/.bin/tsc。没有安装依赖、联网或改动测试绕过环境限制。需在 Node 26、已装锁定依赖且允许本地监听的主会话补跑：

```sh
PATH=/opt/homebrew/bin:$PATH npm run typecheck
PATH=/opt/homebrew/bin:$PATH node --test test/store.test.ts test/store-atomic.test.ts test/agent-store.test.ts test/app-store.test.ts test/review-store.test.ts test/agent-router.test.ts test/app-tasks.test.ts test/app-digest.test.ts
PATH=/opt/homebrew/bin:$PATH node scripts/bench-daemon-idle.mjs
```

当前工作区实际检出 master；`git switch -c daemon-sql` 因无法写 .git/refs/heads/daemon-sql.lock（Operation not permitted）失败，尚未切分支或提交。主会话需解除 Git 写限制后在 daemon-sql 上提交，建议：`TZ=UTC git commit -m 'perf(store): 缓存 SQLite 语句以降低空闲编译开销'`；不 push、不合 main。
