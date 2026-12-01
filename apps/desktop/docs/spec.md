# Heya Mac 规格总纲

Heya 是 heya 的原生 Mac 桌面客户端，用 Go 和 mygo 构建，经 HTTP 与后台通信。常驻对话称 Main chat，用户自己开的只读会话称 Sessions，干活的助手称 Agent。

## 模块与入口

- `main.go` 组装主窗口、设置和托盘，`ui_*.go` 放页面与控件。
- `internal/heyaapi` 管签名、请求与 SSE，`internal/appstate` 管界面状态和动作。
- `internal/features` 放功能模块，[功能地图](feature-map.md) 可按界面找文件、测试和入口。

## 代码约定和验收

按 [Mac 执行须知](../AGENTS.md) 使用部署对应的 Go，依赖锁定，测试离线。改界面同步改功能地图，运行对应 Go 测试及仓库的 `npm run typecheck`。接口以 [App 合同](../../../docs/app-api.md) 为准，服务端见 [heya 总纲](../../../docs/spec.md)。

## 分册索引

- [workspace.md](spec/workspace.md) — 主窗口与公共界面。改今天总览、要事、通知、体检、日志或主题时读
- [sessions.md](spec/sessions.md) — 会话与搜索。改 Sessions、搜索、灰字续写和草稿时读
- [tasks.md](spec/tasks.md) — 任务页与子任务。改任务状态、看板或计划时读
- [attachments.md](spec/attachments.md) — 附件。改导入、发送、预览或复制附件时读
- [review.md](spec/review.md) — 复盘。改 To-do、工作记录检索或 Projects 时读
- [agents.md](spec/agents.md) — 座位与分工。改 Agent、模型、账号管理或分工时读
- [connection.md](spec/connection.md) — 连接、账号与朋友版。改云登录、版本检查、首次引导和分发时读
- [english.md](spec/english.md) — 功能模块与 English。改模块入口、练习、课程或同伴时读
- [ui-packages.md](spec/ui-packages.md) — 界面子包与页面接口。改 `internal/ui/kit`、`internal/pages/<页>`、页面 Host 接口或做逐页迁移时读；含旧名到新名对照表。
- [界面守则](spec/ui-packages.md#界面守则1328老板-2026-11-24-定) — 按钮、关键信息、本地化标点和小窗放大。

Windows 安装版的配对、引导与日志见[第 4 期 Windows 设计](../../../docs/design/windows.md)。共用中英文词条的 Windows 覆盖在 `locales/windows/`。
