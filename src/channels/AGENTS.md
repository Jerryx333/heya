# src/channels：前端适配

- `app/`（Heya 的 HTTP、验签、SSE）：设计读 `docs/design/app.md`，接口合同是 `docs/app-api.md`，改接口同一提交里改合同。
  - `app/index.ts` 只放路由表和 `AppChannel` 主体（启停、验签、SSE 推送）；新路由的处理写进对应领域的 `*-routes.ts`（座位、任务、会话、页面、配对、消息），写成第一个参数为 `AppChannel` 的函数。领域文件之间要调 `AppChannel` 上有委托的方法（`seatStatusJson`、`tasksJson`、`refreshSessions` 等）时经 `app.方法` 调，测试替身才生效。
- `discord/`（唯一能 import `discord.js`）：设计读 `docs/design/discord.md`。
- `file/` 只给测试和录制回放用。
- 提醒、Bark 的坑见 `docs/troubleshooting.md`「App 与提醒」。
