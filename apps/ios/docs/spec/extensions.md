# 系统扩展和演示

 的离线演示从功能地图查入口。六个 `wait-*` 页面显示首页任务原因，`send-after-mac-upgrade` 打开主聊天展示暂存消息。

- 任务页本机记录（：heya 重启、电脑负载高的几十秒任务页整页空白转圈）：`Core/Chat/TaskRecords.swift` 把 `GET /api/tasks/<id>`（不带 `from`）回来的原文按任务存在 `Application Support/heya/tasks/<id>.json`（首次解锁后可读），时间线只留最新 200 条（heya 不带 `from` 本来只给最近 50 条；单个超过 1 MB 再减半，减到一条还超就不存、留着旧的），最多 40 个任务、共 4 MB，最久没读的先删（打开一次算读，一分钟最多记一次）；和这次运行里上回收到的一字不差就不再写盘；`TaskPanelModel` 建的时候有记录就先用（`stale`），读到 heya 的整条换上再存，404 时删掉这单的记录。页脚：等了 1.5 秒还 `stale` 才写灰字 `staleLine`，`stale` 时读失败不出红字（`alert`）。登出、换一台 Mac 时和发送队列、草稿一起清掉（`AppModel.forgetConversation`）；在 Mac 上被移除（账号还在）时只清任务记录（`CloudModel.onForgetMac`）。

- 锁定任务：`TaskSummary.locked` 复用 `TaskLock`（makers），旧服务不带时为 nil。座位/模型行显示 ink2 的 lock 图标和 Locked，读屏「已锁定：只有 <makers> 的模型干活」。换模型先取可主导座位，再按 `GET /api/tasks/lock`（`SeatsModel.lockOptions`）里锁内厂商的 `lead` 名单过滤（座位本身不带厂商，和 Mac 一样读这个接口）；名单还没读到时不列。400 `lock-seat` 提示「这单锁定了，只能换到锁内厂商的座位。」。

- Places：Settings → Places，Home / Office 可 Set to here、Reset to here，左滑 Clear；监测 150 m 范围，只给 heya 发送到达/离开，不发送位置（`PlacesView`、`PlaceFence`）。

- 演示与截图：DesignDemo 的 apps 页只清空等待项，English 注册为 tab，首页 Apps 组为空。`scripts/design-shots.sh` 不自动关闭模拟器，用完手动 `xcrun simctl shutdown <udid>`。

- 分享扩展按 `ImagePrep.maxCount` 最多收 20 张图片，超过的跳过并提示数量。

- 功能模块（设计见 `docs/design/app.md`「功能模块」）：功能在注册表里选位置（`placement`）：`.tab` 在底栏 Home 后面占一格（English），其余在首页 Review 之后一组 Apps，列编进 App、heya 又配了服务（`GET /api/plugins`）的功能；旧 heya 或一个都没有时整组不显示。功能只用 `FeatureContext`、主题、字体和按钮样式，不碰聊天、任务和 `AppModel`；外壳也只在 `FeatureRegistry` 认识功能。根目录 `npm run typecheck` 里的 `scripts/feature-boundary.ts` 按顶层类型名查这两条。
