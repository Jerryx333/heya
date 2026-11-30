# 搜索

## 搜索（「按你的建议做」，照 Mac 的 ⌘K / ⌘F 第一版）

- 入口：首页标题下一条搜索框，点开底部弹层，一律搜「All」；完整记录（主聊天）和任务页右上放大镜，弹层默认
  「This conversation」，搜索框下可切到「All」。手机没有 Sessions 页，所以不搜 Sessions。
- 搜索回归（ v2）：closed/stopped 标题均标已关闭；实时列表状态、目录与时间优先，列表外取命中字段；编号只整词匹配，标题时间统一为 max(createdAt, reportedAt)。`FindTests` 覆盖停止状态、实时标题优先、编号匹配和合并前后时间与排序。
- 规则同 Mac（`Core/Chat/Find.swift`）：每个词都要命中、不分大小写；新的在前，最多 60 条。每条：谁说的、
  所在处（All 时）、时间（今天只写钟点），下面是命中处前后的一段，命中的词加粗、浅主色底。
- This conversation：主聊天搜已加载的（有更早的页时提示上滑带进来），任务搜整条时间线。All：任务标题
  （含 #编号）、所在任务的全文、已加载的主聊天。当前会话没有命中时直接列 All 的结果，上面写
  Nothing in this conversation. Matches in All:。
- 点结果关弹层再打开（`ChatModel.openFind`）：主聊天走 `showMessage`，滚到那条居中亮一次框，heya 折起的长回复
  先展开；任务条目记在 `findSpot`，任务页滚到它居中并亮一次框；任务标题直接打开任务。
- 问 heya（`GET /api/search`）：搜索框停手 0.3 秒后问一次，只认答的正是框里的字；主聊天保留的全部和所有任务的
  标题（含编号、目录名）和完整时间线，不受任务列表的最近 24 小时关闭窗口限制。正文和本地的按 key（`chat:<事件>`、`task:<编号>:<at>:<kind>`）去重、留本地那条，标题在前、其余新的在前；
  This conversation 只取属于当前主聊天或当前任务的。heya 答过就不再提示上滑加载；旧 heya 没有这个路由时只有本地的。
  heya 找到的主聊天老消息走 `showMessage`，`ensureLoaded` 往前翻页（最多 60 页）到它；任务条目是 `.taskAt`，
  `FindSpot` 按时间和 kind 找，不在已读的时间线里时任务页把 `TaskPanelModel.from` 设成它的时间、带
  `?from=` 重读，读到了再滚过去。
- 后台的标题命中是 `kind=task`、`who=title`，携带 `status` 和 `dir`；按 `title:<编号>` 与本地标题去重，保留后台的状态，直接打开任务页，不生成时间线定位。此端没有开着的／已关闭筛选。`FindTests.testOldClosedTitleOutsideListOpensTaskNotTimeline` 验证列表外标题、已关闭标签、去重与打开目标。
