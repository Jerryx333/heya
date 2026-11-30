# 首页夹具来源

从 `apps/ios/Tests/HomeTests.swift` 原文复制 JSON；未调用 iOS 构建。

源仓库提交：`df4ebf6fb67308e96afb14eb909c767ef2bda2cc`

源文件 SHA-256：`a7a2b27955afdfe0f4fdb05ea518805bbe810ae813ffbcfaf3db035cf870e839`

文件名保留 XCTest 方法名和该方法中的 JSON 序号；Android 测试复用相同断言与归组语义。

## 工作单 103：服务端任务快照

`heya-tasks-snapshot.json` 由当前仓库 `18233b22` 的真实 `Store.createAgentTask` → `taskData` → `tasksJson` 生成，沿用 `test/app-tasks.test.ts:537–553` 的 SSE 样例：创建「任务」、请求标 answered、任务转 idle；固定时间 1000000。临时数据库离线生成，cwd 用 `/fixture/work`，不包含私人路径。

来源：`src/agent/tasks.ts:730`、`src/channels/app/task-routes.ts:95`。GET 和 SSE 共用该生成器（`src/channels/app/index.ts:543,617,732`）。原样例里的 `seat/model/effort/endedAt/latestReport/reportedAt` 为 null；`id/title/status` 均非 null，旧 BusinessCodec 已能解析。回归测试另外注入可空展示字段、坏项和混合列表，明确区别真实样例与故障变体。
