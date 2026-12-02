# Heya iPhone 功能地图

每节按「功能 → 文件 → 测试 → 怎么点到」查找。路径相对本 App。界面名称可用于搜索或读屏定位。

## 维护

改界面时同一提交更新地图。路径和代码名用反引号。根目录的 `npm run typecheck` 检查路径、代码名和界面文件覆盖。提交钩子检查界面文件和地图是否一起改动，确实无需更新时在提交说明写「地图不用改：<为什么>」。拿不准的入口标「待核实」。

## 怎么操作和截图

- Debug 构建带 -HeyaDesignDemo <page> 启动，按可见按钮文字或无障碍标签点按，截图用 SimRun 或 `scripts/design-shots.sh`。完整步骤见仓库根目录 skills/heya-repro/SKILL.md。演示数据使用保留域名 `example.invalid`。

| 离线演示页 | 打开的画面 |
| --- | --- |
| home（默认） | Home，含任务、要事和待处理卡 |
| apps | Home，但没有任务、没有等你的卡片 |
| backend-too-old | Home，提示升级 Mac 上的 Heya |
| app-too-old | Home，提示升级这台 iPhone 上的 Heya App |
| task | 任务详情、计划、回报、附件和提问卡 |
| tasklong | 长任务时间线，用于复现滚动卡顿 |
| taskplan | 有提问和未完成计划的任务 |
| taskidle | 有「要你定」回报的空闲任务 |
| children | 带子任务折叠条的任务对话，追加 `-HeyaDemoComposer yes` 预填长草稿和一张图片并从对话标签开始，`-HeyaDemoFocus yes` 自动聚焦，`-HeyaDemoExpand yes` 搭配草稿演示时自动聚焦并在约 5 秒后全屏编辑 |
| children-board | 子任务看板，有待批与后台在跑的子任务 |
| children-home | 父任务行与子任务计数 |
| closesheet | 自动弹出关任务确认卡 |
| newtask | New task 标签，框里预填一句话、目录 `/work/heya` |
| newtask-friend | 同上，但座位带 `recommended`，委派和锁两行不出 |
| settings | Settings 标签首页 |
| agents / agents-friend / agents-old | Agent 页：多工具 / 单工具 / 旧后台提示 |
| team / dispatch | 派单规则子页 |
| ai-source / ai-model / ai-add-api | 账号详情 / 模型详情 / 添加 API 中转站 |
| language | 设置 → 语言页 |
| photos | 选图页，用 xcrun simctl addmedia 给模拟器相册加图 |
| cloud-login | Heya 账号登录页 |
| cloud-approval | 登录页等 Mac 批准：8 位码、`取消` |
| cloud-code | 登录页，验证码已发出，填 6 位码 |
| cloud-hosts | 连接你的 Mac：两台都不在线时的提示和「重新连接」 |
| cloud-account | Heya 账号页 |
| cloud-approve | 账号页批准或拒绝新设备 |
| chat | 完整记录，有表格、图片、审批和任务回复 |
| highlights | 要事页，-HeyaDemoScroll bottom 从页底开始 |
| todo | To-do 页 |
| research | Research 列表 |
| report | Research → 报告「编程代理怎么记住上下文」 |
| toolkit | Toolkit 页 |
| english | 底栏 English 格的入口卡 |
| english-none | English 入口，暂无待处理 |
| english-dot | 练习中出现「等你」提示 |
| english-done | 练习完成页 |
| english-left | 练完返回时的提示 |

## 底栏（Home / English / New task / 设置）

- 文件：`App/HeyaApp.swift`、`App/Features/FeatureRegistry.swift`。
- 测试：`Tests/FeatureShellTests.swift`（`testPlacement`、`testTabsModel`、`testBarAwayInARound`）。
- 怎么点到：始终在底部；推入任务页、完整记录，键盘弹出，English 练习中都会让开；按钮文字 Home、English、New task、设置；离线演示 newtask / settings / english。

## 首页 Home

- 文件：`App/Views/HomeView.swift`、`Core/Chat/HomeLogic.swift`、`App/PerfLog.swift`。
- 测试：`Tests/HomeTests.swift`、`Tests/RedesignTests.swift`、`Tests/PinTests.swift`（`testHomeLists`、`testRunningAndDoneGroups`、`testWaitingRowUsesClockAndNoOwnerBadge`）。
- 怎么点到：底栏 Home；标题 Heya；行文字 要事、Closed、To-do、Research、Toolkit；组标题 Needs you、New reports、Running、Done、Later、Review、Apps；离线演示 home。


### 接口大版本提示

- 文件：`App/Views/HomeView.swift`、`App/DesignDemo.swift`、`Core/API/APIVersion.swift`、`Core/SSE/LiveConnection.swift`。
- 测试：`Tests/APIVersionTests.swift`、`Tests/CloudTests.swift`。
- 怎么点到：连接接口大版本不兼容的 Mac，首页顶部显示「需要升级」。下拉重查。离线演示 -HeyaDesignDemo backend-too-old / app-too-old。
- 主聊天发件箱：`Core/Chat/MessageDelivery.swift`、`App/Views/ChatRowView.swift`、`Core/L10n/Texts/ChatText.swift`。离线截图用 `-HeyaDesignDemo send-after-mac-upgrade`。

## Needs you / New reports

- 待办审批缺少审批详情时，首页标题显示任务号，主会话审批显示审批名称。
- 文件：`Core/Chat/HomeLogic.swift`、`App/Views/HomeView.swift`、`Core/L10n/Texts/HomeText.swift`。
- 未知图标回退和待处理卡片的举手、徽标由 `HomeTests.testUnknownTaskIconFallsBackToColumn`、`HomeTests.testNeedsCardKeepsHandAndBadge` 验证。
- 子任务出错的离线演示用 `-HeyaDesignDemo children-error-row` 看首页，或 `-HeyaDesignDemo children-error` 直接看详情和按钮。
- 测试：`Tests/HomeTests.swift`、`Tests/RedesignTests.swift`、`Tests/HeyaStep2Tests.swift`（`testAskedToDecide`、`testTasksNeedingTheOwnerComeFirst`、`testHomeLinesForPendingItems`）。
- 怎么点到：Home 顶部；没有就整组不出现；组标题 Needs you、New reports；pill 文字 Needs you、Question、Error、New report；离线演示 home / columns。

## 任务列表（Running / Done / Later / Closed、置顶、稍后看、计划进度）

- 文件：`App/Views/HomeView.swift`、`App/Views/TaskPin.swift`、`Core/Chat/HomeLogic.swift`、`Core/API/TaskPlan.swift`。
- 测试：`Tests/HomeTests.swift`、`Tests/RedesignTests.swift`、`Tests/PinTests.swift`、`Tests/HeyaStep2Tests.swift`（`testTheListGoesByWhenEachTaskLastMoved`、`testIdleTaskWithBackgroundCommandsStillRuns`、`testRunningAndDoneGroups`、`testListsByStartWhenChosen`、`testLaterTasksListUnderLater`）。
- 怎么点到：Home 中部；Closed 行推 ClosedTasksView；组标题 Running、Done、Later；行 Closed；长按菜单 Pin to Top / Unpin、Save for Later / Remove from Later；标题行尾 Sort tasks。
- 「需要你」中，ask/do 的具体事项显示在卡片副文，最多两行。任务页顶部同样读取 `activity.why`。
- 等待原因文件：`Core/API/TaskWaitReason.swift`、`Core/API/Phase2Models.swift`、`Core/Chat/HomeLogic.swift`、`Core/L10n/Texts/HomeText.swift`、`App/Views/HomeView.swift`、`App/DesignDemo.swift`。
- 测试：`Tests/Phase2DecodingTests.swift`、`Tests/HomeTests.swift`、`Tests/ChatModelTests.swift`。
- 截图：以 `-HeyaDesignDemo` 分别启动 `wait-approval`、`wait-question`、`wait-do`、`wait-auth`、`wait-error`、`wait-stale`，首页「需要你」只显示对应的 `activity.why` 和场景副标题，登录电脑和过时提示在同一句；其他分栏由 `rowDetail` 显示 `waitReason`。`HomeTests.testWaitingRowPrefersScheduleToExternalReason` 核对「在等别的」定时行优先显示。

## 任务页（总览）

- 文件：`App/Views/TaskBackgroundList.swift`、`Core/Chat/TaskAlert.swift`、`App/TaskAlertPlayer.swift`、`App/Views/TaskSkeleton.swift`、`App/Views/TasksView.swift`、`App/Views/TaskUsageView.swift`、`Core/API/Phase2Models.swift`、`Core/Chat/TaskPanelModel.swift`、`Core/Chat/TaskTurns.swift`、`Core/Chat/TaskRecords.swift`、`Core/Chat/Drafts.swift`、`Core/API/QueueModels.swift`、`Core/API/Phase3Models.swift`。
- 「轮到你」由 `TaskOwnerActions` 和 `TaskNowLine` 显示原因与操作，模型在 `Core/API/TaskFamilyModels.swift`，查看子任务沿用 `ChildRecordSheet`，关闭目标任务沿用 `CloseTaskSheet`，卡住时长由 `TaskNowText` 更新。 没说清去向时只提供「关掉」。 消息未送达时可以重发、撤回到目标任务输入框或关闭任务。 跨机动作支持发件箱请求体，发送或撤回的冲突显示具体原因；动作目标消失时保留已载入的任务页。 任务详情的 `TaskOwnerActions` 接收服务端的引用回报、新任务草稿及终端登录操作。
- 测试：`Tests/TaskAlertTests.swift`、`Tests/Phase3Tests.swift`、`Tests/RedesignTests.swift`、`Tests/DraftsTests.swift`、`Tests/TaskImageTests.swift`、`Tests/TaskReopenTests.swift`、`Tests/DraftsTests.swift`、`Tests/HeyaStep2Tests.swift`、`Tests/TaskRecordsTests.swift`。
- 怎么点到：Home 任意任务行；聊天里的任务行；小组件 heya://task/<id>；New task 开始后的「Task #N started · Open」；查找结果；要事的「在任务 #N」和「回复」；右上 Close / Reopen、Search this conversation、Open the task's terminal；离线演示 task / taskplan / taskidle / closesheet / taskbg。

## 任务页：时间线与回报卡

- 文件：`App/Views/TaskTimeline.swift`、`App/Views/TasksView.swift`、`App/Views/ReadingFold.swift`、`App/Views/FlowLayout.swift`、`Core/Chat/TaskTurns.swift`、`Core/Chat/Timeline.swift`。
- 测试：`Tests/RedesignTests.swift`、`Tests/Phase3Tests.swift`、`Tests/TaskImageTests.swift`（`testReplyChoicesMatchTheMac`、`testTurnTimes`、`testAskedToDecide`、`testTaskDetailDecoding`、`testHeyaNotesAndCauses`、`testTimelineAttachmentsAndOldFields`）。
- 怎么点到：任务页中间；打开停在底部；按钮文字 按建议做、交给 Heya；回复按钮就是回报里引号中的字；Stop and edit、Copy；离线演示 task / taskidle。

## 任务页：计划清单

- 文件：`App/Views/TaskPlanView.swift`、`Core/API/TaskPlan.swift`、`App/Views/TasksView.swift`。
- 测试：`Tests/HeyaStep2Tests.swift`（`testPlanAcceptanceView`、`testQuestionPlanAndThenComeThrough`）。
- 怎么点到：任务页时间线最上面；任务没报计划就没有；读屏标签「Plan, N of M steps done」，每步的值 Done / In progress / Not done；离线演示 task / taskplan。

## 任务页：子任务看板

- 文件：`Core/API/SeatDispatch.swift`、`Core/API/SeatModels.swift`、`Core/Chat/SeatsModel.swift`、`Core/Chat/TaskBoard.swift`、`Core/L10n/Texts/DispatchActivityText.swift`、`App/DesignDemo.swift`、`App/Views/TaskChildrenView.swift`、`Core/API/TaskFamilyModels.swift`、`Core/API/Phase2Models.swift`、`App/Views/TasksView.swift`、`App/Views/HomeView.swift`、`Core/Chat/ChatModel.swift`、`Core/Chat/HomeLogic.swift`、`Core/L10n/Texts/TaskText.swift`。
- 测试：`Tests/DispatchActivityTests.swift`（`testRunningDispatchesSortByStartAndSeat`、`testSeatRowsAndCardLimit`）、`Tests/HomeTests.swift`（`testAChildRowOpensToItsDetail`、`testAChildsCardIsUnderItsRow`、`testTheBoardGroupsAndAgesChildren`、`testAChildAskingItsParentWaitsInTheWaitingGroup`、`testTheBoardFoldedLineAndACountedRow`、`testAChildsPageIsItsParents`）。
- `TaskDispatchActivity.running` 排序，卡片显示前三个座位和剩余数，完整记录的 `ChildDispatchActivityRow` 可各自展开最近 5 步。
- 怎么点到：有子任务时任务页是两页，标题下的分段「对话 | 子任务 N」；两页用系统翻页左右滑；分段读屏名「对话」「子任务 N」；每组标题「组名 · n」；做完了那行是按钮，读屏说明「收起做完了」/「展开做完了」；离线演示 children / children-board / children-home。

## 任务页：回复某一条

- 文件：`App/Views/SelectableText.swift`、`App/Views/TaskReplyLines.swift`、`App/Views/TasksView.swift`、`Core/Chat/HighlightHandoff.swift`。
- 测试：`Tests/Phase3Tests.swift`、`Tests/SelectableTextTests.swift`、`Tests/HighlightsTests.swift`、`Tests/DraftsTests.swift`（`testReplyToOneReport`）。
- 怎么点到：长按回报或 heya 的话，或选中一段，系统菜单最前面；读屏用动作「Reply to this」；要事的「回复」也落到这里；Cancel reply；菜单文字 Reply、Reply to Selection；动作 Reply to this；离线演示 task。

## 任务页：输入框、停止、排队、改了重发、换模型

- 文件：`App/Views/TaskComposerEditor.swift`、`Core/API/QueueModels.swift`、`App/Views/TasksView.swift`、`App/Views/TaskModelMenu.swift`、`Core/Chat/TaskPanelModel.swift`、`Core/Chat/Drafts.swift`、`Core/Chat/SendQueue.swift`。
- 测试：`Tests/RedesignTests.swift`、`Tests/DraftsTests.swift`、`Tests/TaskImageTests.swift`（点击清框、失败放回和保留新草稿）、`Tests/SendQueueTests.swift`（`testQueueBarWaits`、`testWarmOncePerMinute`、`testInterruptAndWithdraw`、`testSwitchSeat`、`testMeteredSwitchSendsYesOnlyWhenConfirmed`、`testSwitchTiersOfferMeteredAndSeatBilling`）。
- 怎么点到：任务页底部；任务开着才有；Send、Interrupt this turn、Queue、Back to the latest、Hide keyboard、Attach images、Stop and edit、Model: …. Switch model；草稿排到第三行时点「展开编辑」，在全屏页点「收起编辑」或发送；离线演示 task / taskidle，长文带图用 children 加 -HeyaDemoComposer yes。

## 任务页：关任务、重开

- 文件：`App/Views/CloseTaskSheet.swift`、`App/Views/TaskReopenButton.swift`、`App/Views/TasksView.swift`、`Core/Chat/TaskPanelModel.swift`。
- 测试：`Tests/TaskReopenTests.swift`、`Tests/Phase3Tests.swift`（`testTaskConflictAndNotFound`）。
- 怎么点到：任务页右上；Close、Close task、Cancel、Reopen；离线演示 closesheet。

## 任务页：标题弹框（用量、上下文、额度）

- 文件：`App/Views/TaskUsageView.swift`、`Core/API/TaskUsage.swift`、`Core/Chat/QuotaFormat.swift`、`Core/Chat/SeatsModel.swift`。
- 测试：`Tests/TaskUsageTests.swift`、`Tests/QuotaFormatTests.swift`。
- 怎么点到：点任务页导航栏中间的标题；点标题；离线演示 task。

## 任务页：实时终端

- 文件：`App/Views/LiveTerminalView.swift`、`Core/SSE/LiveTerminalModel.swift`、`Core/Session/TerminalEmulator.swift`。
- 测试：`Tests/TerminalEmulatorTests.swift`。
- 怎么点到：任务开着时任务页右上终端图标，全屏打开；左上向下箭头关；Open the task's terminal、Close the terminal、More keys、Terminal output、Send / Fill in；文字 接管、退回只看、重连。

## 新任务 New task

- 文件：`App/Views/NewTaskView.swift`、`App/Views/NewTaskPanels.swift`、`Core/Chat/SeatsModel.swift`、`Core/API/SeatModels.swift`。
- 测试：`Tests/SeatsTests.swift`、`Tests/TaskImageTests.swift`（`testNewTaskDefaultsFollowTheOrderTheSeatSwitchesAndDispatch`、`testNewTaskListsSeatsThatTakeWorkTheOffOnesIncluded`、`testANewTaskSendsOnlyTheRolesTheOwnerPicked`、`testNewTaskFolderMenuReadsTheMacsRecentFoldersAndKeepsThemOnFailure`、`testEffortFollowsTheLeadSeatsModel`、`testATaskCanRunOnAnotherOfItsSeatsModels`、`testLockedTaskSendsMakersAndTheOptionsDecode`、`testLockSummaryAndSeatMaker`、`testDelegationAndLockAreTheOwnersOnly`、`testNewTaskBodyWithImagesAndConflictReupload`、`testNewTaskComputer`）。
- 怎么点到：底栏 New task；要事的「开新任务」会切过来并把原文放进框；What should Heya do?、Add images、Clear、Start task、Open；电脑行显示后台更新提示；离线演示 newtask / newtask-friend。

## 要事 Highlights

- 文件：`App/Views/HighlightsView.swift`、`Core/Chat/HighlightsModel.swift`、`Core/API/HighlightsModels.swift`、`Core/Chat/HighlightHandoff.swift`。
- 测试：`Tests/HighlightsTests.swift`。
- 怎么点到：Home「要事」一行；Needs you 里不属于任务的卡片行；导航标题 要事；按钮 知道了、回复、开新任务、「在任务 #N」；离线演示 highlights。

## 完整记录（主聊天）

- 文件：`App/Views/ChatView.swift`、`App/Views/Composer.swift`、`App/Views/ChatRowView.swift`、`App/Views/PendingViews.swift`、`App/Views/ProgressFooter.swift`、`App/Views/ReadingFold.swift`、`Core/Chat/ChatModel.swift`、`Core/Chat/ChatModelActions.swift`、`Core/Chat/ChatModelSending.swift`、`Core/Chat/ChatRows.swift`、`Core/Chat/PendingInbox.swift`、`Core/Chat/ProgressDisplay.swift`、`Core/Chat/MessageDelivery.swift`。
- 测试：`Tests/ChatModelTests.swift`、`Tests/SendQueueTests.swift`、`Tests/ProgressTests.swift`、`Tests/PendingTests.swift`、`Tests/SessionAndCommandTests.swift`、`Tests/EventDecodingTests.swift`、`Tests/Phase2DecodingTests.swift`、`Tests/DeepLinkTests.swift`、`Tests/ImageTests.swift`。
- 怎么点到：设置最底一组「完整记录」；提醒链接、任务里「你在聊天 HH:MM 说的」、查找结果、要事的「回复」会把它推到 Home 上；导航标题 完整记录；Search this conversation、Main chat seat、发送、Back to the latest、Copy、Stop and edit；文字「N 件事等你回」、Interrupt；离线演示 chat。

## 审批、提问、计划卡片

- 文件：`App/Views/CardView.swift`、`Core/Chat/Cards.swift`、`Core/Chat/ChatModelActions.swift`。
- 测试：`Tests/CardFlowTests.swift`、`Tests/CardStateTests.swift`、`Tests/PendingTests.swift`、`Tests/HeyaStep2Tests.swift`（`testAnswerWithPicturesEncodesThem`）。
- 怎么点到：主聊天里、「N 件事等你回」清单里、任务页页脚、要事待处理；Approve、Reject、Go、Revise、Submit、Other answer…、What to change…；label 已处理、Attach images、发送回答；离线演示 task / chat / highlights。

## 查找 Search

- 文件：`App/Views/FindView.swift`、`Core/Chat/Find.swift`、`Core/Chat/DeepLink.swift`。
- 测试：`Tests/FindTests.swift`、`Tests/DeepLinkTests.swift`（`testShowMessageJumpsToTheOwnersMessage`、`testOldClosedTitleOutsideListOpensTaskNotTimeline`）。
- 怎么点到：Home 标题下的搜索框；任务页、完整记录右上放大镜；导航标题 Search；Done；This conversation、All；Home 搜索框 label Search；离线演示 home / task / chat。

## 设置

- 文件：`App/Views/SettingsView.swift`、`Core/L10n/L.swift`、`Core/L10n/LanguageStore.swift`、`Core/L10n/Language.swift`、`scripts/typecheck.sh`、`Core/L10n/ClockFormat.swift`、`App/Views/SettingsComponents.swift`、`Core/Chat/SettingsPresentation.swift`、`App/Views/StatusView.swift`、`Core/Chat/StatusFormat.swift`、`App/Views/Theme.swift`、`Core/Chat/ChatModel.swift`。
- 测试：`Tests/LanguageTests.swift`、`Tests/SettingsPresentationTests.swift`、`Tests/StatusFormatTests.swift`、`Tests/SessionAndCommandTests.swift`。
- 怎么点到：底栏「设置」；上述行文字；演示页 settings；离线演示 settings。

## 派单规则、账号与聊天用的 Agent

- 文件：`Core/L10n/Texts/AccountText.swift`、`Core/L10n/Texts/SeatsText.swift`、`Core/L10n/Texts/SettingsText.swift`、`Core/L10n/Texts/TeamText.swift`、`App/Views/AgentsView.swift`、`App/Views/AgentDispatchView.swift`、`App/Views/AISourceView.swift`、`App/Views/AIAddAPIView.swift`、`App/Views/AIAccountViews.swift`、`App/Views/TeamRuleSheet.swift`、`Core/API/AIAccounts.swift`、`Core/Chat/AIAccountsModel.swift`、`Core/Chat/APIAccountForm.swift`、`Core/Chat/TeamRuleEditor.swift`、`App/Views/SeatsView.swift`、`Core/API/TeamSettings.swift`、`Core/Chat/TeamSettingsModel.swift`、`Core/Chat/SeatsModel.swift`、`Core/API/SeatModels.swift`、`App/DesignDemoSettings.swift`。
- 测试：`Tests/SeatsTests.swift`、`Tests/TeamSettingsTests.swift`、`Tests/AISettingsTests.swift`、`Tests/SettingsPresentationTests.swift`、`Tests/APIAccountFormTests.swift`、`Tests/QuotaFormatTests.swift`。
- 怎么点到：设置 → Agent →「派单规则」或工具 → 账号 →「来源设置」；完整记录右上座位名打开 MainSeatSheet；派单规则、Agent 之间转活、主聊天用哪个 Agent、思考强度、改 + 规则名、删除、＋ 用一句话加规则、生成草稿、确认保存、做、检查、起草、查看全部、来源设置、额度、模型和思考强度、改名 + 来源名、删除 + 来源名、加入 Codex、填 API 密钥添加中转站、给谁用、地址、密钥、必填模型、可选叫法、添加；team、dispatch、ai-source、ai-model、ai-add-api；离线演示 team / dispatch / ai-source / ai-model / ai-add-api。

## 设备

- 文件：`App/Views/DeviceSettingsView.swift`、`App/Views/CloudViews.swift`、`Core/Session/CloudModel.swift`、`App/DesignDemoSettings.swift`。
- 测试：`Tests/CloudTests.swift`、`Tests/CloudDevicePlatformTests.swift`、`Tests/StatusFormatTests.swift`。
- 怎么点到：设置 → 设备；设备、Heya 账号、我的设备、管理设备、当前主机、在 Mac 上切换、连接状态；离线演示 devices。

## 记忆 Memory

- 文件：`App/Views/MemoryView.swift`、`Core/API/APIClient.swift`、`Core/API/Phase3Models.swift`。
- 测试：`Tests/Phase3Tests.swift`（`testMemoryDecodingAndCeilingDays`、`testMemoryRequestsAreSignedAndEncoded`、`testMemoryInvalidArchivedAndGone`）。
- 怎么点到：设置 → 记忆；记忆、已归档、搜索记忆、删除、恢复。

## 地点

- 文件：`App/Views/PlacesView.swift`、`App/PlaceFence.swift`、`Core/API/FenceOutbox.swift`、`Core/API/NetworkHint.swift`、`Core/Session/AppModel.swift`、`project.yml`。
- 测试：`Tests/FenceOutboxTests.swift`、`Tests/NetworkHintTests.swift`。
- 怎么点到：设置 → 地点；设成这里、改成这里、清除、打开 iOS 设置。

## Main chat 终端（只读）

- 文件：`App/Views/TerminalView.swift`、`Core/SSE/TerminalModel.swift`。
- 测试：`Tests/Phase3Tests.swift`（`testTerminalSignedStream`、`testTerminalEndedReasonsAndIgnoresLaterScreen`、`testTerminal404`、`testTerminalUnknownFramesAreIgnored`）。
- 怎么点到：设置 → 主聊天终端；Main chat terminal、重连。

## Heya 账号（云账号）

- 文件：`App/Views/CloudViews.swift`、`App/Views/CloudApproveView.swift`、`Core/Session/CloudModel.swift`、`Core/Cloud/CloudDeviceCode.swift`、`Core/Relay/RelayDialer.swift`、`Core/Session/AppModel.swift`、`App/DesignDemoCloud.swift`。
- 测试：`Tests/CloudDevicePlatformTests.swift`、`Tests/CloudTests.swift`（`testANewPhoneSignsInByAMacsApproval`、`testCancellingTheApprovalStopsWaiting`、`testTheAccountPageApprovesANewDeviceOnTheNodeThatHasTheCode`、`testApprovingUsesTheCodeThatShowedTheDevice`、`testAnApprovalForAnotherDeviceThanTheOneShownIsRefused`、`testAWrongCodeAndANodeNotAnsweringAreToldApart`）。
- 怎么点到：没登录时打开就是登录页；登录后在聊天里 Settings → Heya 账号；登录 Heya 账号、发验证码、登录、换个邮箱、用 GitHub 登录、用 Google 登录、用已登录的 Mac 批准、取消、查看、批准、不批准、重新连接、退出登录；label「管理 …」「新设备上显示的码」；尚无账号时，登录错误提示先在 Mac 注册，并说明官方云中转免费试用和免费激活码；离线演示 cloud-login / cloud-code / cloud-approval / cloud-hosts / cloud-account / cloud-approve。

## Review：To-do、Research

- 文件：`App/Views/ReviewViews.swift`、`Core/Chat/ReviewModel.swift`、`Core/API/ReviewModels.swift`、`Core/Chat/MarkdownBlocks.swift`。
- 测试：`Tests/ReviewTests.swift`。
- 怎么点到：Home → Review 组的 To-do、Research；To-do、Research、Done…、New research、Edit、Publish、Unpublish、Delete、Open on site；离线演示 todo / research / report。

## Toolkit

- 文件：`App/Views/ToolkitView.swift`、`Core/Chat/ToolkitModel.swift`、`Core/API/ToolkitModels.swift`。
- 测试：`Tests/ToolkitTests.swift`。
- 怎么点到：Home → Review 组 Toolkit；导航标题 Toolkit；label Not installed；离线演示 toolkit。

## 图片：发图和看大图

- 文件：`App/Views/PictureViews.swift`、`App/Views/PhotoPicker.swift`、`App/Views/PhotoPreview.swift`、`Core/Media/PhotoSelection.swift`、`Core/Media/ImagePrep.swift`、`Core/Media/AttachmentCache.swift`、`Core/Media/TaskImages.swift`。
- 测试：`Tests/ImageTests.swift`、`Tests/TaskImageTests.swift`、`Tests/PhotoSelectionTests.swift`。
- 怎么点到：任务页 / 完整记录 / 卡片的回形针、New task 的 Add images；关闭、存到相册、分享、去掉这张图、要发的图片 / 正在处理的图片、Attach images；离线演示 task / chat / photos。

## English（功能模块）

- 文件：`Features/English/EnglishView.swift`、`Features/English/EnglishModel.swift`、`Features/English/L10n/EnglishText.swift`、`Features/English/L10n/EnglishFailure.swift`、`Features/English/EnglishPages.swift`、`Features/English/EnglishTyping.swift`、`Features/English/EnglishKeyboard.swift`、`Features/English/EnglishKeys.swift`、`Features/English/EnglishVoice.swift`、`Features/English/EnglishSound.swift`、`Features/English/EnglishEffects.swift`、`Features/English/EnglishSettings.swift`、`App/Features/FeatureRegistry.swift`、`App/Views/FeatureTab.swift`、`App/HeyaApp.swift`、`Core/Chat/FeatureWatch.swift`、`Core/Features/FeatureContext.swift`、`App/SpeechAudio.swift`。
- 测试：`Tests/EnglishTests.swift`、`Tests/FeatureShellTests.swift`（`testApostropheNormalizationAndInput`、`testOmittedApostrophes`、`testMisplacedApostrophesAndFeedback`、`testHardwareApostrophes`、`testMissedApostropheWordKeepsOldKey`、`testHomeIgnoresLateRound`、`testShownWhileLoadingGoesHome`、`testKeyPacks`、`testBundledRewardSoundsDecode`、`testSettingsAndCombo`）。
- 怎么点到：底栏 Home 后面的 English 格；底栏 English；label 退出这组、练习设置、「课程目录：…」、「第 N 句…」、Delete、Letters / Digits、「连对 N」、「N 件新的事等你定」；练习设置 → 按键音，提供合成音和随包附带的 8 个 Cherry MX 录音包，默认「轻点」。离线演示 english / english-none / english-dot / english-done / english-left。

## 小组件（Widget）

- 文件：`Core/Cloud/MacLink.swift`、`Widget/HeyaWidget.swift`、`Widget/HomeWidgetView.swift`、`Core/Widget/WidgetSnapshot.swift`。
- 测试：`Tests/WidgetTests.swift`、`Tests/MacLinkTests.swift`。
- 怎么点到：主屏幕添加小组件；点一行经 heya://task/<id> 打开任务页；label「连不上，显示的是上次的」。

## 分享扩展（Share）

- 文件：`Share/ShareViewController.swift`、`Share/ShareView.swift`、`Share/ShareModel.swift`、`Core/Share/ShareSender.swift`。
- 测试：`Tests/ShareTests.swift`、`Tests/MacLinkTests.swift`。
- 怎么点到：任意 App 的分享面板选 Heya；发给 Heya、发送、取消、重试、撤销、清空；label「要发的图，可以用手指画圈」、「第 N 张…」。

## 公共部件

- 文件：`App/Views/Theme.swift`、`App/Views/SettingsView.swift`、`App/Views/Typography.swift`、`App/Views/FlowLayout.swift`、`App/Views/SelectableText.swift`、`App/Views/ChatRowView.swift`、`App/Views/ReadingFold.swift`、`App/DesignDemo.swift`。
- 测试：`Tests/FontTests.swift`、`Tests/SelectableTextTests.swift`、`Tests/SigningTests.swift`、`Tests/RelayTests.swift`、`Tests/APIClientTests.swift`。
- 怎么点到：设置 → 主题可选「夜紫 / Night Violet」，支持浅色和深色。

## English 同伴

- 文件：`Features/English/EnglishCircle.swift`、`Features/English/L10n/EnglishText.swift`、`Features/English/EnglishModel.swift`、`Features/English/EnglishPages.swift`、`Features/English/EnglishView.swift`。
- 测试：`Tests/EnglishCircleTests.swift`、`Tests/EnglishTests.swift`。
- 怎么点到：English 入口页最下方「一起练」；练习设置里的「我的名字」「不让别人看到我」「别人开始练时提醒我」。

## English 扔东西

- 文件：`Features/English/EnglishThrow.swift`、`Features/English/EnglishCircle.swift`、`Features/English/L10n/EnglishThrowText.swift`、`Core/Features/FeatureContext.swift`、`App/Features/FeatureRegistry.swift`。
- 测试：`Tests/EnglishCircleTests.swift`（`testThrow`、`testHits`）。
- 怎么点到：English 页「一起练」卡。

## English 新建课程

- 文件：`Features/English/EnglishBuild.swift`、`Features/English/EnglishBuildSheet.swift`、`Features/English/EnglishPages.swift`、`Features/English/EnglishModel.swift`、`Features/English/EnglishView.swift`。
- 测试：`Tests/EnglishBuildTests.swift`。
- 怎么点到：English → 自由练 → 课程目录下「新建课程」，打开 EnglishBuildSheet；服务端建课 GET 404 时隐藏；「贴一段英文」「写个场景」「句数」「开始生成」「重试」「关闭」。

## 设置 · 关于你

- 文件：`App/Views/PersonalSettingsView.swift`、`App/Views/SettingsView.swift`、`Core/API/PersonalSettings.swift`、`Core/L10n/Texts/PersonalText.swift`、`Core/L10n/L.swift`、`scripts/typecheck.sh`、`App/DesignDemo.swift`、`Core/Chat/TaskTurns.swift`。
- 测试：`Tests/PersonalSettingsTests.swift`（`testSignedBaseManagedAndConflict`）。
- 怎么点到：设置 → 关于你。

## 新 Agent 页

- 文件：`App/Views/AgentsView.swift`、`App/Views/SettingsView.swift`、`App/Views/AgentDispatchView.swift`、`Core/API/Agents.swift`、`Core/Chat/AgentsModel.swift`、`Core/L10n/Texts/AgentsText.swift`、`App/DesignDemoAgents.swift`、`App/DesignDemo.swift`。
- 测试：`Tests/AgentsTests.swift`、`Tests/SettingsPresentationTests.swift`、`Tests/SeatsTests.swift`。
- 怎么点到：设置 → Agent 打开新页；「分工」并进这一页，设置首页不再单列分工。

## 工作单

- 文件：`App/Views/TaskOrdersView.swift`、`App/Views/TasksView.swift`、`Core/API/TaskOrder.swift`、`Core/L10n/Texts/TaskText.swift`。
- 测试：`Tests/TaskOrderTests.swift`（`testWorkOrdersAndSelfReasonDecode`、`testInternalHandsoffReasonsAreHidden`）。
- 怎么点到：任务页计划上方的工作单整块默认收成一行汇总；点开成每单一行短信息，再点某张用 MarkdownText 显示正文。

## 派单总开关

- 文件：`App/Views/SettingsView.swift`、`App/Views/SwitchesSettingsView.swift`、`Core/API/SettingsSwitches.swift`、`Core/L10n/Texts/SwitchesText.swift`。
- 测试：`Tests/SettingsSwitchesTests.swift`。
- 怎么点到：底栏设置 → 派单，当前连接电脑的主导不动手、隐私遮罩、新任务默认开自动驾驶及电脑名称。

## 新任务模型与设备

- 文件：`App/Views/NewTaskView.swift`、`App/DesignDemoModelSource.swift`、`App/Views/NewTaskPanels.swift`、`Core/API/SeatModels.swift`、`Core/Chat/SeatsModel.swift`。
- 测试：`Tests/TaskOptionsTests.swift`（`testNewTaskModelDeviceCellsAndMeteredConsent`、`testNewTaskLocalModelAndRefusalReasons`、`testEffortLeftAloneTakesANamedTierNotMetered`、`testModelGroupsByMakerInFirstAppearanceOrder`、`testDefaultEffortIsLastAndAutoUsesReadySubscription`）。
- 怎么点到：新任务 → 模型、电脑；离线演示 model-source。

## 账号凭据去重

- 文件：`Core/API/SeatModels.swift`、`App/Views/NewTaskPanels.swift`、`App/Views/TaskModelMenu.swift`、`Core/Chat/SeatsModel.swift`、`App/Views/SeatsView.swift`、`App/Views/TasksView.swift`、`Core/Chat/TaskPanelModel.swift`、`Core/L10n/Texts/UndoText.swift`。
- 测试：`Tests/AccountIdentityTests.swift`、`Tests/Phase3Tests.swift`（`testMainSeatSheetKeepsDirectAndCLISelectableIndependentlyOfCanLead`、`testUndoOfferAndReturnedDraftDecodeWithoutLosingWords`）。
- 怎么点到：v3 主聊天：App/Views/SeatsView.swift 的 MainSeatSheet.mainSeats、MainSeatSheet.otherSeats 按 canMain 分组，同身份直连和 CLI 均保留，当前直连不进禁用组。

## English 课程目录入口

- 文件：`Features/English/EnglishLessons.swift`、`Features/English/EnglishLessonControls.swift`、`Features/English/EnglishPages.swift`、`Features/English/EnglishModel.swift`、`App/DesignDemo.swift`。
- 测试：`Tests/EnglishLessonTests.swift`（`testUndoOfferAndReturnedDraftDecodeWithoutLosingWords`）。
- 怎么点到：English → 自由练 → 课程：按课程展开课列表，current 课优先，显示百分比与已学次数；没有 course 的归自己做的；离线演示 -HeyaDesignDemo english。

## English 按键特效

- 文件：`Features/English/EnglishShockwave.swift`、`Features/English/EnglishShockwaveDraw.swift`、`Features/English/EnglishSparkParticles.swift`、`Features/English/EnglishKeySpark.swift`、`Features/English/EnglishSparkStrength.swift`、`Features/English/EnglishModel.swift`、`Features/English/EnglishView.swift`、`Features/English/EnglishSettings.swift`、`Features/English/EnglishPages.swift`、`Features/English/L10n/EnglishText.swift`。
- 测试：`Tests/EnglishSparkTests.swift`。
- 怎么点到：冲击波 v2：固定浅色版蓝/黄/红/白配色与暖黄→橙→红 heat ramp，速度只放大数量；每 3 个现有按键发环，每到新的 25 答对连击档爆发一次。

## English 打字小猫

- 文件：`Features/English/EnglishCat.swift`、`Features/English/EnglishModel.swift`、`Features/English/EnglishView.swift`、`Features/English/EnglishSettings.swift`、`Features/English/EnglishPages.swift`、`Features/English/L10n/EnglishText.swift`。
- 测试：`Tests/EnglishCatTests.swift`、`Tests/EnglishLessonTests.swift`（`testPawsFollowKeyboardHalves`、`testCatSettingIsOnByDefaultAndForOldFiles`、`testCatSitsStillWithReduceMotion`、`testCatSitsStillWhenIdle`、`testMiniKeyboardPlaces`、`testKeycapRowOrder`、`testKeycapsKeepSix`、`testWrongKeyIsRed`、`testCatTapsThroughTheModel`、`testTypingFailureStillSavesLesson`、`testInvalidCustomSizeReturnsToEntry`）。
- 怎么点到：English 练习页键盘上方一条 118 点高的猫道，右侧一只黑猫坐在自己的迷你小键盘后面，整块约 150 点宽；练习设置 → 手感 →「打字小猫」/ Typing cat 默认开。

## English 更多课程

- 文件：`Features/English/EnglishStore.swift`、`Features/English/EnglishStoreSheet.swift`、`Features/English/EnglishPages.swift`、`Features/English/EnglishModel.swift`、`Features/English/L10n/EnglishText.swift`。
- 测试：`Tests/EnglishStoreTests.swift`。
- 怎么点到：点法：English → 自由练 → 课程菜单最后「更多课程…」；空目录点「去挑一门课」。

## 控件动效

- 文件：`App/Views/ControlMotion.swift`、`App/Views/Theme.swift`、`App/Views/TaskTimeline.swift`、`App/Views/HomeView.swift`、`App/Views/TaskPlanView.swift`、`App/Views/ProgressFooter.swift`。
- 测试：`Tests/ProgressTests.swift`、`Tests/HeyaStep2Tests.swift`（`testPlanCompletionBurst`）。
- 怎么点到：保持任务详情打开，等待实时计划最后一步完成，在该步勾号上看星芒和闪光。任务详情的 `PlanSteps` 调用 `planCompletionBurstStep`，由 `PlanCompletionBurst` 绘制。
- App/Views/ControlMotion.swift：ControlMotion、PressFeedback、CompletionFeedback、CompletionCheck、PlanCompletionBurst。

## 下滑隐藏顶栏

- 文件：`Core/Chat/TaskTopBar.swift`、`App/Views/TasksView.swift`、`App/Views/TaskChildrenView.swift`、`App/Views/TaskTopBarScroll.swift`、`App/Views/TaskBackSwipe.swift`、`Core/Chat/TaskBackSwipePolicy.swift`、`App/DesignDemo.swift`、`Core/Chat/HomeLogic.swift`。
- 测试：`Tests/TaskTopBarTests.swift`、`Tests/TaskBackSwipeTests.swift`、`Tests/HomeTests.swift`。
- 怎么点到：打开任务详情，在时间线上向下滑，再反向滑动恢复顶栏。

「需要你」详情可确认完成、引用事项或打开终端，要事告警可打开关联任务。Claude 登录告警提示在终端输入 `/login`，并可重新检测。首页显示醒目的告警条，Bark 链接从 App 入口直达。对应 `App/Views/TaskUsageView.swift`、`App/Views/TaskChildrenView.swift`、`App/Views/HighlightsView.swift`、`App/Views/HomeView.swift`、`App/HeyaApp.swift`。

## 任务自动驾驶与日报

- 文件：`App/Views/AutopilotView.swift`、`App/Views/TasksView.swift`、`App/Views/NewTaskView.swift`、`App/Views/HighlightsView.swift`、`Core/API/Autopilot.swift`、`Core/Chat/HomeLogic.swift`、`Core/L10n/Texts/AutopilotText.swift`。
- 怎么点到：新建任务或任务详情的「自动驾驶」开关，详情可查「自动放行」。要事页点「自动驾驶日报」，在「做完的」勾选任务并点「关闭所选」。
