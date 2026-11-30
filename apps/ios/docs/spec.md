# Heya iOS 规格总纲

Heya 是 heya 的原生 SwiftUI 客户端，最低 iOS 17。它与 Discord 共用后台和常驻对话，界面把干活的助手称为 Agent。用户登录 Heya 账号后连接自己的 Mac。

## 模块与入口

- `project.yml` 定义 App、分享扩展、小组件和测试，`App/HeyaApp.swift` 是应用入口。
- `App/` 放界面，`Core/` 放签名、接口、SSE、状态与存储，`Features/` 放独立功能。
- [功能地图](feature-map.md) 从页面找到文件、测试和模拟器入口。

## 代码约定和验收

不加第三方依赖。改接口先改 [App 合同](../../../docs/app-api.md)，服务端和客户端一起改。按 [iOS 执行须知](../AGENTS.md) 生成 Xcode 工程，在自建模拟器上跑离线测试。改交互同步改 [交互说明](interaction.md)；改界面同时更新功能地图，检查辅助功能字号。服务端见 [heya 总纲](../../../docs/spec.md)。

## 分册索引

- [architecture.md](spec/architecture.md) — 结构、约定与验收。改工程、模块边界、视觉和测试设置时读
- [home.md](spec/home.md) — 首页和完整记录。改底栏、列表、要事、导航或聊天时读
- [tasks.md](spec/tasks.md) — 任务和工作单。改新建、任务页、实时终端、派单开关和子任务时读
- [connection.md](spec/connection.md) — 连接与安全。改设备签名、登录、中转和通知时读
- [agents.md](spec/agents.md) — 设置与 Agent。改设置、来源、分工和本机习惯时读
- [search.md](spec/search.md) — 搜索。改站内查找、排序或命中定位时读
- [extensions.md](spec/extensions.md) — 系统扩展和演示。改分享、小组件、地点或演示页时读
- [english.md](spec/english.md) — English。改练习、课程、键盘或同伴时读
