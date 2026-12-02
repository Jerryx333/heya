# Heya Mac 功能地图

每节按「功能 → 文件 → 测试 → 怎么点到」查找。路径相对本 App。界面名称可用于搜索或读屏定位。

## 维护

改界面时同一提交更新地图。路径和代码名用反引号。根目录的 `npm run typecheck` 检查路径、代码名和界面文件覆盖。提交钩子检查界面文件和地图是否一起改动，确实无需更新时在提交说明写「地图不用改：<为什么>」。拿不准的入口标「待核实」。

## 怎么操作和截图

- 在 Mac App 目录运行 HEYA_SHOT=<目录> env -u GOROOT nice -n 10 go test -p 1 -run <测试名>.。常规无窗口复现可去掉 HEYA_SHOT。
- 用 ui.NewTester 渲染，按按钮文字或无障碍标签定位。完整复现步骤见仓库根目录 skills/heya-repro/SKILL.md。

## 界面守则

- 文件：`internal/ui/kit/theme.go`。按钮样式和内边距由 Kit 统一设置。
- 测试：`ui_rules_test.go`（`TestButtonsLookClickable`、`TestNoHardcodedListPunctuation`）、`button_height_test.go`（`TestButtonsOneHeight`）。

| 测试 | 环境变量 | 截图 |
| --- | --- | --- |
| `TestAgyChooseShot`、`TestAgyAgentsShot` | `HEYA_SHOT` | `first-setup-choose-agy-dark.png`、`agents-agy-detail-dark.png`，Antigravity 首次引导和额度 |
| `TestTaskWaitReasonShots`（`task_wait_reason_test.go`） | `HEYA_SHOT` | `mac-<场景>.png`，任务行原因和过时提示 |
| `TestFourColumns`（`task_columns_test.go`） | `HEYA_SHOT` | `mac-four-columns.png`，同时下发 `waitingFor` 和 `external` 时仍显示定时行 |
| `TestQueueBarListsWhatWaits`（`queue_test.go`） | `HEYA_SHOT` | `task-queue-light.png`、`task-queue-dark.png` 排队操作 |
| `TestChatFoldsALongScheduledReply`、`TestReplyButtonsSendFromTheChat` | `HEYA_SHOT` | `chat-long-reply-*.png`、`chat-reply-actions-*.png`，完整记录的更早消息、长回复操作及快捷回复，含浅深色 |
| `TestImagePreviewSteps` | `HEYA_SHOT` | `image-preview-*.png`，图片工具栏含浅深色与窄窗 |
| `TestCloudAccountTab`、`TestCloudSuggestedEmail`、`TestCloudMergeNeedsMailedCode` | `HEYA_SHOT` | `cloud-device-rename-*.png`、`cloud-suggest-email-*.png`、`cloud-merge-code-*.png`，含浅深色 |
| `TestDivisionConnectBackClearsSecret`、`TestDivisionFirstChoiceAndReminderPersists`、`TestDivisionShowsCheckSuggestion`、`TestTeamDraftConfirmationAndRuleActions`、`TestRecentAssignmentsAreOneLineEach` | `HEYA_SHOT` | 分工连接、提醒、规则编辑、历史记录，含浅深色 |
| `TestSkillInstalledShots` | `HEYA_SHOT` | `skills-installed-*.png`、`skills-add-*.png`，技能清单和添加表单，含浅深色 |
| `TestSkillDetailsFoldALongDescriptionAndShowTheFactsInARow`、`TestChildRowShowsStepsReportAndRecord` | `HEYA_SHOT` | `skill-detail-*.png`、`task-child-open-*.png`，含浅深色 |

## 今天总览

- 文件：`ui_highlights_frame.go`、`internal/heyaapi/today.go`、`internal/appstate/today.go`、`testdata/today-c1.json`、`internal/demo/today.go`、`internal/pages/today/clock.go`、`internal/pages/today/page.go`、`internal/pages/today/state.go`、`ui_today_host.go`。
- 测试：`today_test.go`、`internal/heyaapi/today_test.go`（`TestTodayNavigationAndFailedRefresh`、`TestTodayShots`、`TestTodayPolarHit`、`TestTodayTooltipAndKeyboard`、`TestTodayRefreshLifecycle`、`TestTodayDurationLevelsAndEmpty`、`TestTodayRequest`、`TestTodayFailedRefreshSharesPendingBudget`、`TestTodayPendingRefreshBounded`）。
- 怎么点到：是「要事」页头的第二段「今天 ⌘2」；ui_highlights_frame.go 的 highlightsFrame 调用 todayPane。

## 读取时的骨架屏

- 文件：`ui_skeleton.go`。
- 测试：`skeleton_test.go`（`TestTaskReadingShowsSkeleton`）。
- 怎么点到：各页原来的读取文字现在是骨架的无障碍名字。

## 屏幕顶部任务进度岛

- 文件：`notch_island.go` 管独立面板、屏幕定位及本机开关，`notch_island_darwin.go` 设透明无边框面板，`ui_notch_island.go` 绘制任务、卡片和会话，`task_island.go` 合并 `askOrder` 的常驻事项与任务提醒，`ui_needs.go` 提供侧栏顺序，`ui_settings.go` 接设置开关，`ui_nav_select.go` 打开任务时清除提醒。
- 测试：`task_island_test.go`（`TestTaskIslandLifecycle`、`TestTaskIslandNeeds`、`TestTaskIslandProgress`、`TestTaskIslandScrollsWithinHalfTheScreen`、`TestTaskIslandApprovalActions`、`TestTaskIslandApprovalShots`、`TestTaskIslandShots`），`notch_island_test.go`（`TestNotchDisplayAndBounds`、`TestNotchIslandSettingPersists`）。设 HEYA_SHOT 生成浅深色岛截图，含双审批和滚到底的场景。
- 怎么点到：有任务在做、刚做完或需要你时，黑岛出现在 Mac 屏幕最上沿。点岛展开，点任务进详情，点卡片或会话跳到左栏对应项。有建议的待办可直接点「按建议做」。新增待办或任务刚做完时保持当前展开状态。审批卡在岛上可直接「批准」或点「拒绝」后确认，点标题仍跳到原卡。Esc 或失焦时收起。设置 → 通用可关闭黑岛。

## 侧栏导航（左栏）

- 文件：`nav_folds.go`、`ui_nav_foot.go`、`ui_task_sort.go`、`ui_nav_width.go`、`ui_nav.go`、`ui_nav_select.go`、`ui_main.go`、`internal/ui/kit/settings.go`。
- 测试：`nav_folds_test.go`、`keyboard_test.go`、`nav_width_test.go`、`task_tiles_test.go`、`task_sort_test.go`（`TestNavGroupsFold`、`TestChosenRowOpensItsGroupOnlyWhileChosen`、`TestOldShortcutsKeepTheirTwo`、`TestNavFoldHeadingsAlign`、`TestConnectionLight`、`TestTabWalksTheRowsAndTheMenu`、`TestArrowsStayInTheBox`、`TestEscapeShutsTheMenuFirst`、`TestCmdNPutsTheCaretInTheBox`、`TestClickingNewTaskPutsTheCaretInTheBox`、`TestNavColumnIsDraggedWider`、`TestOldDoneTasksFoldIntoEarlier`、`TestTasksListByLastMove`、`TestTaskSort`）。
- 怎么点到：一直在；↑/↓ 在行间走，Enter 打开；拖左栏右边缘改宽度，双击恢复默认；New task、Sort tasks、Earlier tasks、Closed、设置；↑/↓/Esc。

## 告警红条（Alert bars）

- 文件：`ui_highlights.go`、`ui_alerts.go`、`internal/pages/highlights/page.go`。
- 测试：`alerts_test.go`（`TestAlertBarsOverTheWindow`）。
- 怎么点到：heya 推来就出现；登录失效和额度故障可点「知道了」只关闭本机横幅，同一 key + since 的故障在重连、重启后不再弹；「知道了」按钮及告警文字。

## 要事页（Highlights，界面写「要事」）

- 文件：`ui_highlights.go`、`ui_highlights_host.go`。
- 测试：`highlights_test.go`、`internal/appstate/highlights_test.go`（`TestHighlightsPage`、`TestHighlightsReply`、`TestHighlightsEmpty`、`TestHighlightsAlertReply`、`TestHighlightsShots`）。
- 怎么点到：左栏 New task 下面的 要事 行；⌘1；File 菜单「要事」；托盘「要事」；要事、知道了、回复、开新任务、在任务 #N、完整记录、Retry；⌘1。

## Needs you 与 New reports

- 文件：`internal/appstate/chime.go`、`ui_task_columns.go`、`ui_needs.go`、`ui_nav.go`。
- 测试：`task_columns_test.go`、`task_stop_shot_test.go`、`needs_count_test.go`、`needs_test.go`、`keyboard_test.go`（`TestNeedsYouRingsOnce`、`TestWaitingForLine`、`TestFourColumns`、`TestColumnNoticeKey`、`TestInterimReportStaysInRunning`、`TestInterimReportWaitsForItsWorkToEnd`、`TestTaskStopShots`、`TestNeedsHeadingCountsOnlyAsks`、`TestNeedsHeadingEnglishSingularReport`、`TestNeedsReportsAndTray`、`TestNeedsKeyboardCycleAndFold`、`TestNeedsTaskAskingToDecide`、`TestNeedsReportNotRepeatedInTasks`、`TestNeedsFailedTask`、`TestKeyboardReachesAnApprovalAndBack`）。
- 怎么点到：左栏；⌘J 依次跳下一个；File 菜单 / 托盘 Next in Needs you；点行打开对应任务或要事页，用键盘 Enter 打开会直接把焦点给卡片第一个按钮；标题 Needs you；行文字 Run a command、Confirm a plan、Heya has a question、Question、New report；⌘J。

## 卡片（审批、提问、计划）

- 审批卡若缺少审批详情，`ui_format.go` 从待办的顶层任务号生成来源和标题。测试为 `ui_format_test.go`。
- 文件：`ui_cards.go`。
- 测试：`cards_question_parts_test.go`、`main_test.go`、`task_plan_test.go`（`TestApprovalCardApproves`、`TestTaskApprovalCardIsLean`、`TestApprovalLinesKeepIndent`、`TestApprovalCardRejectsWithReason`、`TestQuestionCardSendsTheChosenOptions`、`TestPlanCardWantsAWordBeforeRevising`、`TestPlanCardAcceptsThePlan`、`TestTaskPlanAsksAndAnswerPictures`）。
- 怎么点到：在所属任务页底部或要事页「待处理」里就地回答；完整记录里也能答；批准、拒绝、带理由拒绝、提交、发送、开始、修改、取消、添加图片或文件。

## 任务列表（Running / Done / Later / Closed、置顶、稍后看、计划进度）

- `ui_task_header.go` 的操作随能力协商，登录命令按任务提供，引用回报保留 `messageId`。 `ui_tray.go` 的关联告警直达任务，同一次本机 Claude 掉登录合并到实时告警通知。

- 「需要你」用 `columnWord` 和 `cardNavTitle` 显示服务端 `activity.why`（含登录电脑和过时提示）。其他栏用 `taskRowLabel` 显示 `waitReason`，定时行优先。离线截图用 `TestTaskNeedsYouRowNamesFailedChild`。
- 文件：`ui_task_background.go`、`ui_task_groups.go`、`pins.go`、`ui_task_menu.go`、`ui_task_plan.go`、`ui_dir_wait.go`、`ui_tasks.go`、`ui_computers.go`、`ui_nav.go`。
- 图标回退、进行中的回报和待处理卡片由 `TestUnknownTaskIconFallsBackToColumn`、`TestRunningTaskRowShowsReportLabel`、`TestNeedsCardRowKeepsHandAndBadge` 验证。
- 等待行的时钟及操作徽标由 `TestWaitingTaskRowUsesClockAndNoOwnerBadge` 验证。
- 测试：`task_tiles_test.go`、`task_groups_test.go`、`computers_test.go`、`pins_test.go`、`menu_look_test.go`（`TestTaskWaitReasonShots`、`TestTaskBackgroundActivitySummary`、`TestReportRowMenu`、`TestIncompletePlanPresentation`、`TestTaskGroups`、`TestTaskUnderwayLine`、`TestTaskQuietRedraw`、`TestTaskGroupsDirWait`、`TestTaskTileState`、`TestTaskTilesList`、`TestTaskRowsShowTheirDirectory`、`TestTaskDisplayStateOverridesLifecycle`、`TestTaskIdleWithBackgroundRunning`、`TestTaskOnAnotherMac`、`TestTaskOnAnotherComputer`、`TestQuietComputerBannerAfterFiveMinutes`、`TestPinTaskToTop`、`TestPinErrorShowsInTheColumn`、`TestSaveForLater`）。
- 怎么点到：左栏；点行打开任务页；右键任务行是任务页 ⋯ 的同一份菜单：开着的 Pin to Top / Unpin，开着关着都有 Save for Later / Remove from Later，还有复制编号、在访达中打开目录、关闭任务；右键菜单项 Pin to Top、Unpin、Save for Later、Remove from Later；Dismiss pin error；行文字 、3/5。

## 新任务（New task）

- 文件：`ui_tasks.go`、`ui_task_picker.go`、`ui_task_lock.go`、`ui_starters.go`、`ui_task_computer.go`、`ui_task_options.go`、`ui_task_dispatch.go`、`ui_task_model.go`、`ui_model_names.go`。
- 测试：`newtask_friendly_test.go`、`main_test.go`、`seats_test.go`、`task_lock_test.go`、`task_lock_row_test.go`、`recent_test.go`、`composer_narrow_test.go`、`outputs_test.go`、`attach_test.go`、`task_model_test.go`、`task_computer_test.go`、`task_handed_only_test.go`（`TestNewTaskDelegationAndLockExplainThemselves`、`TestNewTaskFormSendsTheRequest`、`TestNewTaskToastFades`、`TestNewTaskKeepsTheLastSeat`、`TestNewTaskShowsAtTheTopOfTheList`、`TestNewTaskDispatchMenu`、`TestNewTaskDispatchMenuWhileOff`、`TestLockRequest`、`TestCompletionHistorySkipsLockedTask`、`TestNewTaskLockRowTurnsOnce`、`TestNewTaskMenuListsTheDirsTasksUsed`、`TestStarters`、`TestNewTaskWithOnlyAnAttachment`、`TestNewTaskPicksMakerModelTier`、`TestTaskComputerPick`、`TestNewTaskMenuSaysWhyHandedOnlyAndPaused`）。
- 怎么点到：左栏 New task；⌘N；File 菜单 / 托盘 New Task；GitHub 页、要事页的「New task / 开新任务」会带着文字跳来；New task、Send、Starting…、菜单项 Default、Recent、Choose folder…、厂商、模型、推理强度、账号、仅本任务、None、Per job、Lock、Locked · …；提示条 Open the task；⌘N。

## 输入框（灰字续写、附件、快捷回复）

- 文件：`drafts.go`、`ui_composer.go`、`ui_completion.go`、`completion.go`、`ui_attach.go`、`ui_tasks.go`。
- 测试：`composer_bar_shot_test.go`、`completion_test.go`、`attach_test.go`、`keyboard_test.go`、`drafts_test.go`、`fixes_test.go`（`TestTaskComposerBarButtonsOneHeight`、`TestComposerBarShot`、`TestComposerCompletionKeysAndIME`、`TestComposerGhostIsPreviewOnly`、`TestComposerModelGuess`、`TestComposerCompletionScreenshot`、`TestAttachmentsDropUploadAndSendWithoutWords`、`TestAttachmentsLimitAndFailureSayWhy`、`TestRemoveShowsOnHover`、`TestReturnSendsShiftReturnBreaks`、`TestFailedUploadRetries`、`TestOverfullBoxWaits`）。
- 怎么点到：各页底部；Return 或 ⌘Return 发送，Shift+Return 换行；Attach files、Send、Queue、Sending…、Interrupt、Continue、How's it going?、Do as suggested、Remove <文件名>、Retry <文件名>、View <文件名>。

## 任务页（Task）

- 文件：`ui_tasks.go`、`ui_task_handoff.go`、`ui_format.go`、`ui_task_background.go`、`ui_attach.go`、`ui_replies.go`、`ui_advice_log.go`、`internal/appstate/task_kept.go`。
- 测试：`internal/appstate/task_kept_test.go`、`skeleton_test.go`、`main_test.go`、`task_tiles_test.go`、`task_background_test.go`、`heya_note_test.go`、`replies_test.go`（`TestReopenedTaskShowsTheKeptRecordQuietly`、`TestTaskReadingShowsSkeleton`、`TestTaskDetailShowsTheStepAndTimeline`、`TestAdviceButtonSendsTheOwnersWords`、`TestTaskDetailKeepsTheLatestAtTheBottom`、`TestTaskReportCopiesAfterAConversation`、`TestTaskDetailShowsTurnTimes`、`TestTaskDetailIdleWithBackgroundRunning`、`TestReportImagesKeepTheirShape`、`TestTaskBackgroundLines`、`TestTaskBackgroundFolds`、`TestReplyButtonsSendToTheTask`、`TestHandoffButtonSendsToHeya`）。
- 怎么点到：点左栏任务行、Needs you 行、通知、查找结果、在任务 #N、Outputs 里的 Open the task；Loading…、Nothing yet、按建议做、Message this task…、Show the report these words answer、Show it in the main chat、Fold background／Show background。

## 任务卡：为什么挑它、Heya 问要不要记住习惯

- 文件：`ui_ais.go`、`ui_pick_steps.go`、`ui_task_team.go`、`ui_team_rule.go`、`internal/heyaapi/team.go`、`internal/heyaapi/models.go`、`internal/appstate/team.go`。
- 测试：`team_test.go`、`internal/heyaapi/team_test.go`（`TestSeatOffNoteTellsSwitchedOffFromPaused`、`TestTaskModelMenuOpensOnAliasSeat`、`TestTaskPickAndRuleOffer`、`TestRuleOfferFailureKeepsQuestion`、`TestTeamConflictRefreshesWithoutOverwrite`、`TestTaskPickDecodesWithoutInventingOldReasons`、`TestTeamSignedContractAndConflict`）。
- 怎么点到：打开任务，在页底看分工理由或「以后…都交给…？」卡。

## 任务页：顶部收起

- 文件：`ui_computers.go`、`ui_nav.go`、`ui_task_header.go`。
- 测试：`computers_test.go`、`task_header_test.go`（`TestTaskOnAnotherComputer`、`TestQuietComputerBannerAfterFiveMinutes`、`TestTaskHeaderFolds`）。
- 怎么点到：Label Fold task header/ Show task header。

## 任务页：计划清单（Plan）

- 文件：`ui_task_plan.go`、`ui_task_reopen.go`、`internal/heyaapi/plan.go`。
- 测试：`task_plan_test.go`、`task_plan_shot_test.go`（`TestTaskPlanAcceptance`、`TestTaskPlanUnverifiedStaysChecked`、`TestTaskPlanFolds`、`TestTaskPlanDroppedAndEarlier`、`TestTaskPlanAsksAndAnswerPictures`、`TestHeyaStep2Shots`）。
- 怎么点到：任务页标题下；左栏行上的 2/5 是同一数据；卡片 Label Fold plan/ Show plan；文字 Plan。

## 任务页：子任务

- 文件：`ui_nav.go`、`ui_dispatch_activity.go`、`ui_task_board.go`、`ui_task_child_record.go`、`internal/heyaapi/dispatch.go`、`ui_board_width.go`、`main.go`、`ui_main.go`、`ui_task_header.go`、`ui_task_plan.go`、`ui_task_reopen.go`、`ui_tasks.go`、`ui_task_children.go`、`internal/appstate/actions.go`、`internal/heyaapi/task_message.go`（安全拦截拒绝时在发送失败处显示原因）、`ui_card_owner.go`、`ui_nav_select.go`、`ui_task_groups.go`。
- 「轮到你」一行由 `taskNowLine` 和 `taskNowActions` 绘制，打开子任务完整记录沿用 `openChildRecord`。 没说清去向时只提供「关掉」。 消息未送达时可以重发、撤回到目标任务输入框或关闭任务。 通过任务输入框读取操作错误，子任务的未送达消息不到时限时仍显示「在等别的」。
- 测试：`task_columns_test.go`、`task_children_test.go`、`internal/heyaapi/dispatch_test.go`、`dispatch_activity_test.go`、`board_width_test.go`（`TestClosedParentUsesColumn`、`TestPromotedClosedTaskRowAt`、`TestDispatchActivityOptionalContract`、`TestDispatchActivityLine`、`TestRunningDispatches`、`TestChildBoardDispatchActivity`、`TestDispatchActivityEnglish`、`TestChildRecordScrollStaysInTheLayer`、`TestTaskChildrenWords`、`TestTaskChildrenOnPage`、`TestCardOnFoldsSubtaskIntoParent`、`TestChildCardOpensParentPage`、`TestTaskWaitingOnChildCardStaysShown`、`TestSplitChildCards`、`TestNoChildrenNoList`、`TestChildRowShowsStepsReportAndRecord`、`TestTaskBoardShutsAndOpensNarrow`、`TestTaskBoardOpenShutOnTaskSwitch`、`TestTaskBoardIgnoresOldBoardOpenByOwner`、`TestTaskPageSaveDropsBoardOpenByOwner`、`TestTaskBoardNewChildCardKeepsShut`、`TestTaskBoardQuietAges`、`TestTaskBoardRowCounts`、`TestTaskBoardChildAsksParent`、`TestTaskBoardBackground`、`TestTaskBoardShots`、`TestBoardWidthDragsKeepsAndRestores`、`TestBoardWidthNarrowWindowKeepsMiddle`）。
- `runningDispatches` 排序，`childDispatchCardActivity` 显示前三个座位和剩余数，`childDispatchActivity` 在卡片展开区和完整记录里逐行展开各自最近 5 步。
- 怎么点到：主任务页右侧 340 宽的子任务看板；不管窗口多宽、有没有新卡，都默认收起。

## 任务页：回复某条与发送

- 文件：`ui_task_send.go`、`ui_conversation.go`、`ui_tasks.go`。
- 测试：`heya_note_test.go`、`task_reply_menu_test.go`、`conversation_test.go`、`fixes_test.go`（`TestHeyaAutoContinueNote`、`TestReplyToAReportFromItsMenu`、`TestSelectingCopies`、`TestSelectingCopiesInChatAndTasks`、`TestTaskWordsLeaveTheBoxAtOnce`、`TestTaskWordsThatCannotGoStay`、`TestTaskSendOutcomeStaysWithItsTask`）。
- 怎么点到：在回报上右键 Reply，选中一段后右键 Reply to Selection；回报下方的回复建议按钮直接发；右键菜单 Reply、Reply to Selection、Copy、Copy All；Cancel；Put back。任务因安全拦截停住时，点击回复建议按钮会显示一般安全或网络安全拦截提示。

## 任务页：排队与打断

- 文件：`ui_tasks.go`、`ui_queue.go`。
- 测试：`queue_test.go`、`attach_test.go`、`internal/heyaapi/queue_test.go`（`TestTypingWakesTheTask`、`TestQueueBarListsWhatWaits`、`TestQueueEditPutsTheWordsBack`、`TestQueueDeleteAndPaused`、`TestTaskStopOnlyInterrupts`、`TestTimelineShowsWhatWentIn`、`TestQueueWordsSayWhatItWaitsOn`、`TestQueueEditBringsAttachmentsBack`）。
- 怎么点到：任务在跑时在输入框里发话；框空时点 ■；Send now、Edit、Delete、Paused、Interrupt。

## 任务页：终端（Open in Terminal）

- 「轮到你」的关闭按钮显示目标编号，沿用任务关闭确认。用 `TestTaskNowActions` 验证目标和子任务提示，并生成卡住时长、关闭确认截图。
- 文件：`ui_task_header.go`、`ui_task_screen.go`、`ui_task_terminal.go`、`ui_task_reopen.go`。
- 测试：`task_terminal_test.go`（`TestSettingsShowsTaskTerminal`、`TestAttachCommand`、`TestAttachScript`）。
- 怎么点到：任务页右上 ⋯菜单里的一项；Open in Terminal。

## 任务页：目录（改目录、等目录）

- 文件：`ui_task_cwd.go`、`ui_dir_wait.go`。
- 测试：`task_cwd_test.go`、`dir_wait_test.go`（`TestTaskDirChipAutoAndMove`、`TestTaskDirLabel`、`TestTaskDirWait`、`TestDirWaitWords`）。
- 怎么点到：任务页输入框下的文件夹 chip；等目录时多一个 chip，菜单里 放行：现在就开始；菜单项 Folder、Recent、Choose folder…、放行：现在就开始；提示 Where the task works · a new session there from the next turn。

## 任务页：模型与锁

- 文件：`ui_pick_steps.go`、`ui_task_team.go`、`internal/appstate/task_preview.go`、`ui_tasks.go`、`ui_task_lock.go`、`ui_composer.go`、`ui_model_names.go`、`ui_task_options.go`。
- 测试：`task_switch_preview_test.go`、`task_handed_only_test.go`、`queue_test.go`、`metered_switch_test.go`、`recent_test.go`、`internal/heyaapi/queue_test.go`（`TestTaskSwitchPreviewAndSameProvider`、`TestMeteredModelNameNotClipped`、`TestTaskModelMenuListsHandedOnlyGreyed`、`TestTaskModelChipSwitches`、`TestTaskModelChipPicksModel`、`TestPeerTaskSelectionMeteredAsksFirst`、`TestTaskModelChipMeteredSeatAsksFirst`、`TestModelName`、`TestMainChatShowsItsDirAndModel`）。
- 怎么点到：任务页输入框下的模型 chip（ 起和新任务页同一套「厂家 → 模型 → 强度」三列：列能主导的座位，Claude Code、Codex 座位列全部模型，别的只列自己的；点模型就换，只换强度不带模型；任务的座位是名录里没列出的全名时，按同一账号那一行亮着；锁定任务只列锁里厂商的座位）；锁只能在新任务时加，任务页只显示；菜单标题「模型」「思考强度」「换 Agent」；chip Locked · …。

## 任务页：重开与关闭

- 文件：`ui_task_menu.go`、`ui_task_reopen.go`、`ui_tasks.go`。
- 测试：`task_menu_test.go`、`task_menu_shots_test.go`、`task_reopen_test.go`、`dialog_test.go`、`internal/heyaapi/task_reopen_test.go`（`TestTaskMenu`、`TestTaskMenuShots`、`TestReopenClosedTask`、`TestCloseTaskAsksFirst`、`TestCloseTaskShortcut`）。
- 怎么点到：关闭在任务页右上 ⋯菜单最后一项「关闭任务 ⌘⇧W」，上面一条分隔线，不用红；重新打开仍是右上按钮，旁边同样有 ⋯；开着的任务按 ⌘⇧W 等同点关闭任务，同样先弹确认框；Close、Reopen。

## 任务页：用量（Usage）

- 文件：`ui_task_usage.go`。
- 测试：`ui_task_usage_test.go`（`TestTaskUsageDecodesAndReads`、`TestTaskUsageContextRedAbove`、`TestTaskUsageCost`）。
- 怎么点到：任务页标题下那行末尾，点击弹出浮层；提示 The session's context now; click for what this task spent in all, its dispatches too；浮层标题 Usage by seat and model。

## 派单显示

- 文件：`ui_dispatches.go`。
- 测试：`dispatch_activity_test.go`、`dispatches_test.go`、`internal/appstate/dispatches_test.go`（`TestDispatchActivityLatest`、`TestDispatchLine`、`TestDispatchesIdleTaskAndChat`、`TestDispatchesSessionWithoutTerminal`）。
- 怎么点到：任务行、Sessions 行、任务页和完整记录底部；靠文字。

## 完整记录（主聊天，Main chat）

- 文件：`ui_settings_nav.go`、`ui_chat.go`、`ui_chat_progress.go`、`ui_highlights.go`。
- 测试：`highlights_test.go`、`main_test.go`、`chat_view_test.go`、`conversation_test.go`、`queue_test.go`、`internal/appstate/highlights_test.go`、`internal/heyaapi/queue_test.go`（`TestFullRecordAtSidebarFoot`、`TestChatShowsHeyaReply`、`TestChatSendsAndConfirms`、`TestChatShowsTheRound`、`TestChatFoldsTaskReplies`、`TestChatKeepsOneLinePerTask`、`TestProgressWording`、`TestFullRecordOutsideSettings`、`TestMainChatOpensAtItsEnd`、`TestAskProgressSendsTheQuestion`）。
- 怎么点到：主窗口左下角固定栏 完整记录；Settings 窗口不再保留此入口；完整记录、Load earlier、Open ›、Retry、重试；提示 Open the task。

## Sessions（只读会话记录）

- 文件：`ui_sessions.go`、`ui_conversation.go`、`session_files.go`。
- 测试：`sessions_test.go`、`conversation_test.go`、`internal/heyaapi/sessions_test.go`（`TestSessionsNavigationAndDetails`、`TestSessionsListIsCompact`、`TestDoneNotificationOpensItsSession`、`TestNoSessionsGroup`、`TestSessionPaneIsAConversation`、`TestThinkingFoldsAndOpens`、`TestPastedImagesShowInTheBubble`、`TestSelectingCopies`）。
- 怎么点到：等你里的会话、完成通知；启用的 Sessions 组；Sessions、Retry sessions、Thought process、会话标题与摘要。

## Review 组：To-do、Projects

- 文件：`ui_highlights_frame.go`、`ui_review.go`、`internal/pages/projects/page.go`、`internal/pages/projects/state.go`、`internal/pages/todos/page.go`、`ui_projects_host.go`、`ui_todos_host.go`。
- 测试：`review_test.go`、`review_pages_test.go`（`TestReviewHiddenThroughTheTunnel`、`TestReviewTodos`、`TestReviewProjectsPage`、`TestReviewProjectsAdd`、`TestReviewPagesHeyaHas`）。
- 怎么点到：左栏 Review 组；To-do、Projects、Mark done、Done、Find、Add、Save、Describe again、Delete、Back to projects。

## Heya 账号

- 文件：`ui_cloud_activation.go`、`internal/ui/kit/trial.go`、`cloud_activation.go`、`ui_main.go`、`ui_cloud.go`、`cloud_account.go`、`cloud_approve.go`、`internal/cloud/devicecode.go`、`ui_onboarding.go`、`internal/heyacli/cloud.go`、`ui_cloud_link.go`、`cloud_link.go`、`internal/cloud/link.go`。
- 测试：`cloud_activation_test.go`（`TestCloudTrialHTTPAndActivation`、`TestCloudTrialDeadlineLocksDesktopEntrypoints`、`TestCloudTrialRelayClose4007`、`TestCloudTrialLegacyAccount`、`TestCloudTrialCacheLocksOfflineStartup`、`TestCloudTrialRemainingRounding`、`TestCloudActivationForbiddenRefreshesAndUnlocks`），`cloud_two_heya_test.go`、`cloud_test.go`、`cloud_review_test.go`、`internal/cloud/client_test.go`、`internal/cloud/integration_test.go`、`cloud_link_test.go`、`internal/appstate/integration_test.go`（`TestTwoHeyasOneKeepsOtherRemoves`、`TestTwoHeyasAnsweredNoticeCloses`、`TestCloudPendingOlderListCannotCloseNewerNotice`、`TestCloudAccountTab`、`TestCloudSignInFailsOverAndGitHub`、`TestCloudAllowNewDevice`、`TestGuideSignInStep`、`TestCloudApproveDevice`、`TestCloudSignInByApproval`、`TestCloudJoinedNoticeWaitsForSignIn`、`TestCloudSettingsWindowSignedOut`、`TestCloudKeyRevokedPairsAgain`、`TestCloudOAuthCancelDuringFinish`、`TestCloudForeignErrorLink`、`TestCloudLinkGitHubOffersMerge`、`TestCloudSignInOffersMergeAndNoKeepsApart`、`TestCloudLinkEmail`、`TestCloudMergeNeedsMailedCode`、`TestCloudSuggestedEmail`、`TestCloudLinkEmailOldNode`）。
- 怎么点到：⌘, → 设备 → Heya 账号；没登录时打开 Heya 就是登录页，设置窗口也只有登录页；登录页有「激活码（可选，有就填）」；首次引导「欢迎使用 Heya」下第一屏；弹窗由每 2 秒的 cloudTick 查本机 heya 的 /api/cloud/pending 弹出；试用还剩几天或几小时、输入激活码；试用结束时主窗口只显示居中的激活页，提供联系邮箱、输入激活码和退出登录；⌘, 仍可打开账号页。Heya 账号、发验证码、登录、用 GitHub 登录、重试、退出登录、改名、移除、知道了、不是我的，移除、用已登录的 Mac 批准、查看、批准、不批准。

## 所有用户

- 文件：`ui_settings.go`、`ui_settings_nav.go`、`internal/heyaapi/cloud_users.go`、`internal/appstate/cloud_users.go`、`cloud_invites.go`、`ui_invites.go`、`internal/cloud/admin.go`、`internal/heyaapi/cloud.go`、`internal/pages/cloudusers/page.go`、`internal/ui/kit/time.go`、`ui_cloud_users_host.go`、`ui_pages.go`。
- 测试：`cloud_activation_test.go`（`TestCloudUsersTrialLabels`、`TestCloudUsersHideTrialWhenAdminAccountsFails`），`cloud_android_test.go`、`cloud_invites_test.go`、`cloud_users_test.go`（`TestAndroidDevicePresentation`、`TestAndroidSortsWithPhones`、`TestInvitesHiddenForOthers`、`TestInvitesMakeAndList`、`TestCloudUsersTab`、`TestCloudUserRowsSelf`、`TestCloudUsersTabBeforeTheRead`），`ui_cloud_users_host_test.go`（`TestCloudUserDeleteOutcome`）。
- 怎么点到：⌘, 打开设置时 selectSettings 先用 ?last=1 拿 heya 上次的名单，再慢读一次；页底 刷新 让 heya 跳过一分钟缓存、重新去两台服务器读；所有用户、刷新、重试、生成激活码、复制。名单同时显示管理员接口提供的试用或激活状态。允许删除的账号在行标题旁显示「删除」，弹窗提供「取消」和「永久删除」。删除成功或账号已不存在时立即移除对应账号并刷新。删除结果未知时刷新名单并显示提示。
- 截图：`cloud_users_shots_test.go` 的 `TestCloudUsersDeleteShots`。设 `HEYA_SHOT=<目录>` 输出深色的删号前名单、中英文确认框、删号后名单和 403 提示。

## Research 页

- 文件：`internal/pages/research/page.go`、`internal/pages/research/state.go`、`ui_research_host.go`。
- 测试：`research_test.go`（`TestResearchPage`、`TestResearchDraftEditAndDelete`、`TestResearchEditorOpensAtTop`、`TestResearchNew`、`TestResearchPublishAndUnpublish`、`TestResearchTakedownNote`）。
- 怎么点到：左栏 Review 组 Research 行；Research、New research、Start、Edit、Publish、Unpublish、Delete、Open on site、Back to research、Cancel。

## GitHub 页

- 文件：`internal/pages/github/page.go`、`ui_github_host.go`。
- 测试：`github_test.go`（`TestGitHubPage`、`TestParseGitHub`、`TestGitHubBody`）。
- 怎么点到：左栏 Review 组 GitHub 行；每次进来停在最新一天；GitHub、New task、Open on GitHub ↗、No picks yet、日期 chip。

## 全家桶页（Toolkit）

- 文件：`internal/pages/toolkit/page.go`、`internal/pages/toolkit/state.go`、`internal/pages/toolkit/upgrade.go`、`ui_toolkit_host.go`。
- 测试：`toolkit_test.go`、`internal/appstate/toolkit_test.go`（`TestToolkitPage`、`TestToolkitCells`、`TestToolkitWord`）。
- 怎么点到：左栏 Review 组 Toolkit 行；Toolkit、Tool、Not checked yet、Have Heya upgrade。

## 成果页（Outputs）

- 文件：`ui_outputs.go`、`ui_outputs_fetch.go`、`internal/pages/outputs/page.go`、`ui_outputs_host.go`。
- 测试：`outputs_shots_test.go`、`outputs_test.go`（`TestOutputsShots`、`TestOutputsPage`、`TestOutputsElsewhere`、`TestStarters`、`TestOutputTooLargeLine`、`TestOutputUnsupportedLine`）。
- 怎么点到：要事 · 成果的第一个分页「文件」；回报下方 Show … 链接只看这个任务的；Preview <文件名>、Open <文件名>、More · <文件名>、Filter files、Show all、Open the task；截图 outputs_shots_test.go 的 TestOutputsShots。

## Apps 组与 English 右栏

- 文件：`ui_side_window.go`、`ui_side_zoom.go`、`ui_apps.go`、`ui_side.go`。
- 测试：`internal/features/english/apostrophe_test.go`、`apps_test.go`、`side_test.go`、`internal/features/english/wide_test.go`（`TestApostropheSlots`、`TestApostrophePageKeys`、`TestOmittedApostrophes`、`TestMisplacedApostrophesAndFeedback`、`TestAppsEnglish`、`TestAppsOldHeya`、`TestAppsHidden`、`TestAppsAskedAgainOnReconnect`、`TestEnglishPackSource`、`TestSidePaneOpensBesideTheTask`、`TestSidePaneOverlaysWhenNarrow`、`TestSideGrowsTheWindow`、`TestSideShortcut`、`TestSideCloseButtonShuts`、`TestSidePanePopsOutToAWindow`、`TestSidePaneRemembersWindowOrColumn`、`TestSideWindowGoesBackToTheColumn`、`TestSideWindowCloseTurnsEnglishOff`、`TestSideWindowRowDoesNotOpenTheColumn`、`TestSideWindowZooms`、`TestSideWindowFitsItsSize`、`TestSideWindowShortcutCycles`、`TestSideZoomKeepsRoomInASmallWindow`、`TestSideZoomSmallWindowSaysWhatItShows`、`TestWideLayout`、`TestGameScale`、`TestWideMemoryCardFits`、`TestSideWindowShots`）。
- 怎么点到：左栏 English 行；⌘E 或 File 菜单 English；English。

## 查找（Search ⌘K / Find in Conversation ⌘F）

- 文件：`ui_find.go`、`ui_find_local.go`、`ui_find_modal.go`。
- 测试：`find_test.go`、`find_closed_test.go`（`TestFindInTaskJumpsToTheEntry`、`TestFindAllOpensATask`、`TestFindFromTheBox`、`TestFindHereFallsBackToAll`、`TestFindATaskByFolder`、`TestFindFolderChips`、`TestFindOneRowPerTask`、`TestFindOnlyClosed`、`TestFindOldClosedTaskOutsideList`、`TestFindLiveStateOverridesSearch`、`TestFindStoppedEverySource`、`TestFindTitleNumberAndTimeStayStable`）。
- 怎么点到：⌘K、⌘F；File 菜单 Search…、Find in Conversation；框开着时再按只换范围；⌘K、⌘F、↑↓、↩、esc；按钮 本会话、全部、开着的、含已关闭、只看已关闭、主会话、去会话；结果卡 Label <谁>: <片段>。

## 设置页（独立窗口）

- 文件：`ui_settings.go`、`ui_settings_design.go`、`ui_settings_window.go`、`ui_settings_nav.go`、`internal/appstate/stream.go`、`settings_local_watch.go`、`internal/pages/skills/page.go`。
- 测试：`settings_sync_note_test.go`、`review_pages_test.go`、`settings_shots_test.go`、`dialog_test.go`、`team_test.go`、`theme_test.go`（`TestSettingsPagesSayWhatSyncs`、`TestSettingsTabsWithoutOwnerScripts`、`TestSettingsPagesShots`、`TestQuestionOverSettings`、`TestQuestionFollowsTheWindowInFront`、`TestSettingsFrameRefreshesSettings`、`TestLocalSettingsFromACommand`）。
- 怎么点到：左栏齿轮「设置」或 ⌘,；打开默认在「Agent」；每页页头第三行小字写哪些多台同步、哪些只这台；设置、设置分页、干活、账号和设备、偏好、AI、技能、设备和账号、所有用户、权限、通用、体检和反馈。

## 设置 · AI · 分工与规则

- 文件：`ui_agents.go`、`ui_agents_backups.go`、`ui_agents_detail.go`、`ui_team.go`、`ui_team_rule.go`、`ui_seats.go`、`ui_switches.go`、`internal/appstate/team.go`、`internal/heyaapi/team.go`。
- 测试：`agents_paused_backup_test.go`、`agents_backup_chain_test.go`、`team_test.go`、`seats_test.go`、`agents_test.go`、`ai_page_test.go`、`ai_wrapup_test.go`、`rule_switches_test.go`、`language_m4_test.go`、`main_backups_test.go`、`agents_shot_test.go`、`internal/appstate/team_test.go`、`internal/heyaapi/team_test.go`（`TestAgentsCheckSameMakerNote`、`TestAgentsCheckSameMakerNoteMainWrites`、`TestTeamPageWithAndWithoutRules`、`TestFriendSingleSubscriptionHidesRulesAndGuard`、`TestTeamConflictRefreshesWithoutOverwrite`、`TestTeamDraftConfirmationAndRuleActions`、`TestRecentAssignmentsAreOneLineEach`、`TestRecentHiddenWhenAllFollowDefault`、`TestRuleEntryHiddenWithoutSmallModel`、`TestAgentsSegmentsAndToolDrilldown`、`TestAIPageRulesUnderDivision`、`TestDivisionRulesBlockMenuAndGuardSwitch`、`TestRuleSwitchesOnDivision`、`TestRuleSwitchesFailedRead`、`TestTeamPageEnglishM4`、`TestAgentsMainBackupsAddOrderRemove`、`TestAgentsMainFromBackupLeavesBackups`、`TestAgentsMainBackupMeteredNote`、`TestAgentsMainBackupNotPrivateNote`、`TestAgentsPausedBackupIsTaggedOnItsRow`、`TestAgentsRefusalClearsAndTierSaves`、`TestAgentsEnglishAndShots`、`TestAgentsMainBackupsShot`、`TestTeamRefreshesOnFrameAndWriteNotSessionPolling`、`TestRuleOffersSignedContract`、`TestRuleOfferShots`）。
- 怎么点到：设置 → AI 直接显示分工；右上和底部数量卡进入账号和 Agent 管理页；看Agent、看分工。

## 设置 · AI

- 文件：`ui_settings.go`、`ui_ai_page.go`、`ui_settings_nav.go`、`ui_agents.go`、`ui_ai_providers.go`、`ui_ai_provider_accounts.go`、`ui_ai_add.go`、`internal/heyaapi/provider_add.go`、`internal/appstate/provider_add.go`、`internal/demo/pages.go`、`ui_ai_provider_detail.go`、`internal/heyaapi/provider_detail.go`、`internal/appstate/provider_detail.go`、`ui_ai_subscription_detail.go`、`internal/heyaapi/usage.go`、`internal/appstate/usage.go`、`internal/appstate/providers.go`、`internal/heyaapi/providers.go`、`internal/pages/providers/page.go`、`internal/pages/usage/page.go`、`ui_ai_usage_host.go`、`ui_providers_host.go`。
- 测试：`ai_main_metered_test.go`、`ai_page_test.go`、`ai_add_subscriptions_test.go`、`internal/appstate/accounts_order_test.go`、`ai_add_test.go`、`internal/heyaapi/provider_add_test.go`、`ai_provider_detail_test.go`、`internal/heyaapi/provider_detail_test.go`、`ai_subscription_detail_test.go`、`ai_usage_test.go`、`internal/heyaapi/usage_test.go`、`ai_wrapup_test.go`、`ai_providers_test.go`、`ai_providers_scale_test.go`、`ai_providers_free_test.go`、`ai_accounts_fake_test.go`、`internal/heyaapi/providers_test.go`（`TestAIPageHidesLegacySyncDiagnostics`、`TestAIPageSaysMainWillBeMetered`、`TestAIPageSegmentsAndHeading`、`TestAIPageNoCardsUnderTheBody`、`TestAIAddSubscriptionGroup`、`TestAIAddSubscriptionClaude`、`TestAIAddCodexClosesToolDetails`、`TestAIAddSubscriptionAccountsReadFails`、`TestAccountsLateAnswerDoesNotWin`、`TestAccountsRetryWhileReading`、`TestAccountsWatchClearsReadFailed`、`TestAccountsReadAcrossClear`、`TestAccountsWatchAcrossClear`、`TestAccountsChangeAcrossClear`、`TestAccountsClearBeforeRead`、`TestAIAddSubscriptionRetryOnce`、`TestProvidersRoutesAnswer`、`TestAIAddOpensSearchesAndPicks`、`TestAIAddSucceeds`、`TestAIAddFailures`、`TestAIAddNeedsNoMagpie`、`TestAIProviderMigrationRetry`、`TestAIAddCustom`、`TestAIPresetsContract`、`TestAddAIProviderContract`、`TestAIProviderDetailOpensAndGoesBack`、`TestAIProviderDetailChangesKey`、`TestAIProviderDetailFetchesModels`、`TestAIProviderDetailAgents`、`TestAIProviderDetailEndpoints`、`TestAIProviderDetailKeyErrorOnlyInKeyBlock`、`TestAIProviderDetailDeletes`、`TestChangeAIProviderKeyContract`、`TestRefreshAIProviderModelsContract`、`TestSetAIProviderAgentsContract`、`TestDeleteAIProviderContract`、`TestProviderDetailInvalidHasNoMessage`、`TestAISubscriptionDetailOpensAndGoesBack`、`TestAISubscriptionDetailQuota`、`TestAISubscriptionDetailSignIn`、`TestAISubscriptionDetailModelsAndAgents`、`TestAISubscriptionDetailUses`、`TestAISubscriptionDetailDeletes`、`TestAIUsageEmpty`、`TestAIUsageAccountsAndBalances`、`TestAIUsageOnlyWindowsGiven`、`TestAIUsageFailed`、`TestAIUsageBalancesReading`、`TestUsageContract`、`TestAIProviderNoNextOrNowCards`、`TestAIBillingFromHeyaFirst`、`TestAIProviderSignInStates`、`TestAIMeteredKeyUnderClaudeListedOnce`、`TestAIProvidersListKindsAndOrder`、`TestAIProvidersLockedSwitchSaysWhy`、`TestAIProvidersSwitchAndOffInPlace`、`TestAIProvidersUnreadable`、`TestAIProvidersEmpty`、`TestAIProvidersAtRealScale`、`TestAIProvidersWithoutAccounts`、`TestAIProvidersFreeSources`、`TestAIProvidersContract`、`TestSetAIProviderDisabledContract`、`TestAIProvidersLocalOnly`）。
- 怎么点到：设置左栏第一项「AI」；分工页隐藏旧后台的同步诊断字段，避免显示内部标识和路径；详情 <名字>、回到供应商列表、启用 <名字>、<名字> 的更多操作、换密钥、新的 API 密钥、验一下并换、取消、拉一次模型清单、给 Claude Code 用 / 给 Codex 用 / 给 Heya 直连 用、删除 <名字>（确认后显示「正在删除…」）；详情 <名字>、回到供应商列表、启用 <名字>、<名字> 的更多操作、重新登录 <名字>、删除 <名字>、开关 <模型名>。

## 设置 · AI · Agent 段

- Windows 朋友版隐藏 Agent 页的派单组件卡、Qwen Code 等工具接入（`agentConnectTools`）、AI 分工的派单设置、通用的主导不动手开关、新任务的派单选项及任务详情中的派单工作单和规则建议；主导 Agent 仍可选。测试 `TestAccountsTabHidesUnsupportedDispatch`。
- Qwen Code、OpenCode：设置 → AI → Agent → 添加，或分工选择器的「连接」。`ui_agents_connect.go` 的 `agentConnectTools` 提供安装命令复制、版本提示与添加，Qwen Code 另有终端登录提示；`ui_agents_list.go` 显示入口，`ui_agents_pick.go` 按用途过滤，`ui_agents_detail.go` 的 `agentAccountCard` 显示只能派活的说明与删除入口。测试 `agents_qwen_test.go` 的 `TestAgentsConnectQwenStates`（没装、没登录、版本不支持、可添加、只能派活五种界面；`HEYA_SHOT=<目录>` 存截图）及 `TestAgentsConnectOpenCode`（版本提示和直接添加）。
- WorkBuddy AI、Qoder、豆包：macOS 朋友版从同一个 `agentConnectTools` 添加入口发起测试，显示安装提示、测试进度和失败原因；`agentAccountCard` 显示 App 的能力说明。`ui_agents_pick.go` 允许豆包选作纯文字查资料。后端标了 `unsupported` 的工具（Windows 上的 OpenCode、Qwen Code 等）只显示「Windows 上暂不支持」。测试 `agents_qwen_test.go` 的 `TestAgentsConnectApps`（没装、可添加、只能派活、豆包只出文字、测通失败显示原因；`HEYA_SHOT=<目录>` 存截图）。
- Antigravity：分工的「连接」菜单通过 `ui_agents_connect.go` 的 `agentConnectOptions` 和 `agentConnectPanel` 打开终端登录；设置 → AI → Agent → Antigravity，可在 Google 账号下看周额度和 5 小时额度（`agentAgyQuota`、`internal/heyaapi/usage.go`、`TestAgyAgentsShot`）。

- 文件：`ui_agents_meta.go`、`ui_agents_pick.go`、`ui_agents.go`、`ui_agents_list.go`、`ui_agents_model.go`、`ui_agents_detail.go`、`ui_ais.go`、`ui_accounts.go`、`ui_accounts_local.go`、`ui_seats.go`、`ui_main_mac.go`、`ui_settings.go`、`internal/heyaapi/agents.go`、`internal/appstate/agents.go`、`internal/demo/agents.go`。
- 测试：`ai_page_test.go`、`agents_claude_button_test.go`、`agents_fixture_test.go`、`agents_test.go`、`agents_shot_test.go`、`agents_layout_test.go`、`agents_pairing_test.go`、`team_test.go`、`accounts_test.go`、`accounts_local_test.go`、`seats_test.go`、`main_mac_test.go`、`internal/heyaapi/agents_test.go`、`internal/appstate/agents_test.go`、`internal/appstate/accounts_test.go`（`TestAgentsSyncNoteNamesOtherComputers`、`TestAIPageAgentSegmentNoRepeats`、`TestAgentsClaudeButtonFollowsSignIn`、`TestAgentsAccountsReadFails`、`TestAgentsEnglishAndShots`、`TestAgentsDetailShot`、`TestAgentsModelMenusAreConsistent`、`TestAgentsToolAndAccountDisableTheirChildren`、`TestAgentsLeadOnlyStaysOutOfLanes`、`TestAgentPickChoicesLeavesOutReadOnlyForChange`、`testAccountAPI`、`TestAgentsReadFailureKeepsIndependentEntries`、`TestAgentsPage`、`TestAgentsSegmentsAndToolDrilldown`、`TestAgentsAddPanelOpensAndCloses`、`TestAgentsDetailRowsAndSwitches`、`TestAgentsPrimarySendsOnlyChangedLane`、`TestAgentsMainAndSelf`、`TestAgentsBackupsOrderRemoveAdd`、`TestAgentsConflictAndValidation`、`TestAgents404`、`TestAgentsSingleToolAndSettingsEntry`、`TestAgentsRefreshFromTeamAndFailedConflictRead`、`TestAgentsEffortOrderAndSave`、`TestAgentsInactiveToolsExpandAndKeepOrder`、`TestAgentsUsageIsAccountAndModelSpecific`、`TestAgentsLoginHintOnlyWhenSignedOut`、`TestOldAccountForUsesTheCredentialNameOnly`、`TestAgentAccountWithoutCredentialHasNoAccountActions`、`TestAgentSourceForUsesTheAccountsOwnSource`、`TestAgentSourceForLeavesUnpairedAccountAlone`、`TestAgentSeatForTakesOnlyThePairsOwnSeat`、`TestPausedSourceDisablesModelsAndChat`、`TestSourceCostAndQuotaAreNeverGuessed`、`TestSourceQuotaShowsReadingTime`、`TestLocalCLIStates`、`TestLocalCLIAddAndTerminalLogin`、`TestLocalCLIAddRefusal`、`TestLocalCLIShots`、`TestRaccoonSeatListedAndSwitch`、`TestAgentModelRowsShowModelAndEffort`、`TestAgentModelMenuHasNoModelSwap`、`TestQuotaText`、`TestSeatSessionActionsRespectCapabilities`、`TestXhzPoolSwitch`、`TestXhzPoolUnderItsSource`、`TestAgentsSignedContract`、`TestAgentsErrorsPreserveOnlyError`、`TestAgentPickKeyEncoding`、`TestChangeAgentsPauseRefreshesSeatStatus`）。
- 怎么点到：看Agent、看分工。加自定义中转账号时须填模型，预设可用自带模型。

## 设置 · 技能

- 文件：`internal/appstate/skills.go`、`internal/pages/skills/ask.go`、`internal/pages/skills/confirm.go`、`internal/pages/skills/detail.go`、`internal/pages/skills/skills.go`、`ui_skills_host.go`。
- 测试：`skills_test.go`、`internal/heyaapi/skills_test.go`、`internal/appstate/skills_test.go`（`TestSkillsRowFeaturedFirstAndInstalledBehindItsButton`、`TestSkillTextInstallAndScriptConsent`、`TestSkillToggleRemoveUpdateAndStatuses`、`TestSkillAddPrefillGithubAndFolderPlan`、`TestSkillsOneListWithSourcesAndBuiltinIsNotRemovable`、`TestSkillsElsewhereFoldsAndGivesToHeya`、`TestSkillsSearchCoversBothParts`、`TestSkillInstalledShots`）。
- 怎么点到：左栏齿轮或 ⌘, →「技能」；技能、在用、精选、过滤技能、Heya 在用的 N、＋ 添加技能、这台电脑上还有 n 个技能没给 Heya 用、给 Heya 用、＋ 添加技能、让 Agent 写、从文件夹导入…、从 GitHub 导入…。

## 设置 · 设备和账号

- Windows 换账号后自动重新配对，随后把本机后台接到新账号。重新连接卡片的「退出登录」可重新开始。入口见 `cloud_join.go` 和 `ui_pairing.go`。

- 文件：`ui_devices.go`、`ui_cloud.go`、`ui_main_mac.go`、`ui_main.go`、`ui_settings.go`、`internal/pages/devices/page.go`、`ui_devices_host.go`。
- 测试：`team_test.go`、`main_mac_test.go`、`cloud_test.go`、`cloud_link_test.go`、`dialog_test.go`（`TestDivisionSettingsShots`、`TestConnAdvancedFolded`、`TestMainMacSwitch`）。
- 怎么点到：设置 → 设备和账号；Heya 账号、批准新设备（默认显示填码框，点标题收起并清除设备码和提示）、我的设备、刷新、这台 Mac、别的电脑、这台的连接、跨电脑后台版本提示、高级、改走中转、切回原路、解除配对；Label「账号 <邮箱> 的菜单」「<设备名> 的菜单」「这台的连接的菜单」。

## 设置 · 权限

- 文件：`automation_darwin.go`、`ui_tray.go`、`internal/appstate/privacy.go`、`internal/pages/permissions/page.go`、`ui_permissions_host.go`。
- 测试：`ui_permissions_test.go`、`internal/appstate/privacy_test.go`（`TestSettingsPermissionsTab`、`TestPermissionsOfHeyaItself`、`TestPermissionsOnAMacWithoutDaemon`、`TestPrivacyGroups`、`TestPrivacyGuide`、`TestPrivacyPlaces`）。
- 怎么点到：设置 → 权限，切过来重新检查；还缺 N 项提示条、重新读一次、发一条测试通知、现在申请、打开系统设置；授权引导小窗里「拖动 <程序名>」、完成。

## 设置 · 主题

- 文件：`ui_settings_theme.go`、`assistant_name.go`、`settings_local_watch.go`、`locales/zh-Hans.json`、`locales/en.json`、`language.go`、`ui_tray.go`、`ui_first_lang.go`、`agreement.go`、`ui_cloud.go`、`scripts/build-dist.sh`、`internal/pages/appearance/page.go`、`internal/ui/kit/theme.go`、`ui_appearance_host.go`。
- 测试：`assistant_name_test.go`、`theme_test.go`、`language_test.go`、`first_lang_test.go`（`TestAssistantNameSaveShowsAndPersists`、`TestAssistantNameLocalRefreshAndFailedReset`、`TestThemeIsPickedAndKept`、`TestDarkOnlyThemeKeepsHeyaDark`、`TestNewThemesAreReadable`、`TestNightVioletContrastInInteractiveStates`、`TestAppearanceIsPickedAndKept`、`TestLanguageIsPickedAndKept`、`TestCatalogsSayEveryMessageInEveryLanguage`、`TestFirstScreensSwitchLanguage`）。
- 怎么点到：设置 → 通用。从上到下是深色模式、主题、语言、任务页、助手名字、派单开关、关于你、最后是快捷键块。主题可选「夜紫 / Night Violet」，支持浅色和深色。

## 设置 · 快捷键

- Windows 的菜单和窗口用 Ctrl 作主快捷键；左栏、关闭任务、图片预览、功能窗口缩放和 English 卡片显示对应按键。

- 文件：`ui_settings_shortcuts.go`、`shortcuts.go`、`shortcuts_runtime.go`、`settings_local_watch.go`、`app_menu.go`、`ui_settings.go`、`ui_settings_nav.go`、`ui_settings_window.go`、`internal/pages/shortcuts/page.go`、`ui_shortcuts_host.go`。
- 测试：`shortcuts_ui_test.go`、`shortcuts_test.go`（`TestShortcutSettingsRecordingAndReset`、`TestShortcutSettingsOccupiedAndGlobalModifiers`）。
- 怎么点到：设置 → 通用，最下面「快捷键」块，标题右边「改快捷键」。

## 分工改版离线截图

- 文件：`ui_team.go`。
- 测试：`team_test.go`（`TestDivisionSettingsShots`）。
- 怎么点到：用 HEYA_SHOT 运行 TestDivisionSettingsShots 打开离线设置窗口。

## 菜单栏菜单与托盘

- 文件：`app_menu.go`、`ui_tray.go`、`ui_needs.go`、`main.go`。
- 测试：`update_menu_test.go`、`needs_test.go`（`TestAppMenuChecksForUpdatesOnlyInABuildThatUpdates`、`TestNeedsReportsAndTray`）。
- 怎么点到：系统菜单栏；托盘图标；菜单项文字如上。

## 通知

- 文件：`ui_tray.go`、`ui_card_reminders.go`、`main.go`、`main_ready.go`，系统输入空闲来自 `internal/ui/idle_darwin.go` 和 `internal/ui/idle_other.go`。
- 测试：`notifications_test.go`、`main_test.go`、`internal/appstate/notifications_test.go`（`TestNotificationPagesAndPrivacy`、`TestChatAndTaskNotificationOpensPage`、`TestNotificationFailureLoggedWithCategoryAndPermission`、`TestTestNotificationAndShownLogged`、`TestTaskSoundFilesExist`、`TestNotificationTitlesSaysWhatsWaiting`）。
- 待批卡和单卡 30 分钟提醒显示实际所属任务，多张同时到期会合并为一条，点开进入其中第一张。系统空闲 15 分钟后恢复操作，解锁且待办在线就绪时，前台选中「需要你」的第一张卡，后台点汇总通知可打开同一入口。新卡通知在卡片已满 30 分钟时计为已提醒。未满时，卡片仍待批则到期再提醒一次。提醒测试见 `card_reminders_test.go`。
- 怎么点到：自动；托盘 Send Test Notification 立即发一条测试的。

## 配对与首次引导

- 本机专用口与 403 配对提示在 `internal/appstate/local_socket.go`、`internal/appstate/actions.go`。配对界面遇到 403 `local-only` 显示「请从本机的 Heya 配对，或更新 Heya」。

- 首次引导的 API 中转表单要求自定义来源填写模型，预设可用自带模型。
- 首次引导的 `guideChoose` 可选 Antigravity，安装后在终端完成 Google 登录和首次设置（`internal/firstrun/agy.go`、`TestAgyChooseShot`、`TestAgyGuide`）。

- 文件：`internal/firstrun/loginpath.go`、`ui_onboarding_free.go`、`internal/firstrun/free.go`、`ui_onboarding_api.go`、`ui_pairing.go`、`ui_first_card.go`、`ui_setup.go`、`ui_composer.go`、`ui_onboarding.go`、`main.go`、`internal/ui/kit/rows.go`。
- 测试：`onboarding_test.go`、`internal/firstrun/free_test.go`、`main_test.go`、`setup_test.go`、`app_version_test.go`（`TestGuideChoosePutsTheReadyAgentOnTop`、`TestStartingShowsNothingBeforeTheKeychainAnswers`、`TestAutomaticPairingPage`、`TestConnectionViews`、`TestSetupNeeded`、`TestFriendOpensOnTheMainWindow`、`TestFirstTaskWaitsForSetup`、`TestSetupShellPages`、`TestSetupConnectingAfterUnpair`、`TestSetupOverLeavesItToThePairingPage`、`TestGuidePages`、`TestGuideAPIPages`、`TestGuideAPIFormDropsAnAnswerToWhatItNoLongerHolds`、`TestCredentialsStayInTheKeychainUnlessTheBuildSaysSo`）。
- 怎么点到：没配对或被吊销时自动显示；朋友版在没装后台的 Mac 上首次打开直接进主窗口，引导在新任务页的卡片里走，配完、连上后自动换成三栏，输入框里写的第一条还在、点 Send 就发；重试、重新连接、先把 Heya 配好、先选个 Agent、换一个 Agent、退出 Heya、重新打开登录页、打开「应用程序」文件夹。

## 许可协议、激活码和停用

- 文件：`cloud_account.go`、`agreement.go`、`ui_locked.go`、`internal/appstate/connection.go`、`internal/appstate/stream.go`、`internal/heyaapi/sse.go`、`ui_cloud.go`、`internal/cloud/login.go`。Windows 登录页用词条 `CloudIntroWindows`，由 `TestWindowsCloudIntroUsesComputerWording` 检查。
- 测试：`agreement_test.go`、`internal/appstate/locked_test.go`、`internal/cloud/client_test.go`（`TestAgreementAsksOnceAVersion`、`TestInviteSentAndDescribed`）。
- 怎么点到：许可协议只在朋友版构建出现，同意过这一版就不再问，记在 ~/.config/heya/agreement.json；首屏显示 Apache-2.0 许可说明和官方云中转条款，中英协议也由 build-dist.sh 放进磁盘映像；同意并继续、不同意，退出、激活码（可选，有就填）、重新登录；官方云中转试用到期后显示激活页，可联系管理员获取免费激活码。

## 崩溃报告与反馈（朋友版）

- 文件：`ui_report.go`、`ui_feedback_card.go`、`internal/report/send.go`、`internal/pages/checkup/feedback.go`。
- 测试：`report_ui_test.go`、`feedback_card_test.go`（`TestTheCrashQuestionIsAskedOnceAndRemembered`、`TestDontSendIsRememberedAndEscapeIsNot`、`TestTheCrashQuestionShowsBeforePairing`、`TestFeedbackGoesWithWhatTheUserChose`、`TestReportsAreHeyaForFriendsOnly`）。
- 怎么点到：启动时发现没报过的崩溃就问一次；Help 菜单；设置 → 体检和反馈；heya 起草了反馈时卡片自动弹出；弹窗 Label Heya 意外退出了、Send Feedback、给 Heya 作者的反馈、反馈已发出；输入框 Label Feedback；开关 Label「发送崩溃报告」；按钮 发送、不发送、发给开发者、不发。

## 体检和反馈

- 文件：`ui_doctor.go`、`ui_report.go`、`internal/heyaapi/doctor.go`、`internal/appstate/doctor.go`、`internal/report/diagnostics.go`、`internal/pages/checkup/page.go`、`internal/pages/checkup/state.go`、`internal/pages/toolkit/local.go`、`ui_checkup_host.go`。
- 测试：`doctor_test.go`、`report_ui_test.go`、`toolkit_test.go`、`internal/heyaapi/doctor_test.go`、`internal/report/diagnostics_test.go`、`internal/appstate/toolkit_test.go`（`TestDoctorSectionRunsAndShowsFixes`、`TestFeedbackCarriesTheCheckUp`、`TestFeedbackDialogFitsWindowWithCheckUp`、`TestSettingsFeedbackScrollsToTheLastCheck`、`TestTaskStartExitOffersCheckUpAndFeedback`、`TestDoctorActionLabelsAreExact`、`TestDoctorActionOpensHeyaPages`、`TestDoctorActionTasksPicksNeedsYou`、`TestDoctorLoginAndInstallCommands`、`TestFeedbackGoesWithWhatTheUserChose`）。
- 怎么点到：体检、重新体检、工具箱、更新、反馈、附上体检结果、看会一起发出去的内容、发送、已发送 ✓、崩溃报告；体检项按钮 去登录、打开设备页、打开权限设置、重新安装、打开 Agent 设置、打开任务页、打开终端看看。

## 更新（朋友版）

- 文件：`main.go`、`app_menu.go`。Windows 正式包和测试包的菜单均经固定 Host 检查更新，见 `app_menu_windows_items.go`、`update_menu_windows_test.go`。Windows 窗口共用 `main_native.go` 设置的应用图标。
- 测试：`update_menu_test.go`、`app_version_test.go`（`TestAppMenuChecksForUpdatesOnlyInABuildThatUpdates`、`TestAppVersionIsMygoJSONs`）。
- 怎么点到：启动后不久和每天自动查；菜单项手动查；Check for Updates…。

## 看大图与复制图片

- 文件：`ui_preview.go`、`ui_conversation.go`、`ui_attach.go`、`thumbnail.go`。
- 测试：`image_step_test.go`、`image_zoom_test.go`、`image_copy_test.go`、`image_sharp_test.go`、`image_memory_test.go`、`thumbnail_test.go`。
- 怎么点到：点缩略图；Esc 或点旁边关闭，关了停在原页；Close image、Previous image、Next image、Fit to window、Zoom image、Retry full size；右键 Copy Image。

## 确认框与右键菜单

- 文件：`ui_dialog.go`、`internal/ui/kit/dialog.go`、`internal/ui/kit/menu.go`。
- 测试：`dialog_test.go`、`menu_look_test.go`（`TestQuestionDialog`、`TestReturnAnswers`、`TestDangerButtonIsReadable`、`TestQuestionDroppedWithThePage`、`TestMenuLooksAndMovesAsTheSystems`、`TestMenuChoosesWhereTheHeldButtonLetsGo`）。
- 怎么点到：危险操作前自动弹；右键任务行、消息块、图片；确认框面板 Label 为它的标题；取消；菜单项文字。

## 公共部件

- 文件：`ui_format.go`、`ui_markdown.go`、`ui_model_names.go`、`watch.go`、`drafts.go`、`session_files.go`、`thumbnail.go`、`internal/ui/kit/icons.go`、`internal/ui/kit/skeleton.go`、`ui_spinner.go`。
- 测试：`button_height_test.go`、`clock_test.go`（`TestClockFollowsLanguage`）。
- 怎么点到：待核实。

## English 练到哪、怎么拆

- 文件：`internal/features/english/steps.go`、`internal/features/english/steps_view.go`、`internal/features/english/texts_steps.go`。
- 测试：`internal/features/english/steps_test.go`（`TestStepBoxesAndFills`、`TestStepShots`）。
- 怎么点到：左栏 English → 开始一组 → 练习页顶栏。

## English 同伴

- 文件：`ui_circle_toast.go`、`internal/ui/idle_darwin.go`、`internal/ui/idle_other.go`、`internal/features/english/circle.go`、`internal/features/english/cards.go`、`internal/features/english/model.go`。
- 测试：`internal/features/english/circle_test.go`、`internal/ui/idle_darwin_test.go`、`internal/features/english/name_prompt_test.go`（`TestCircle`、`TestCircleFirstName`、`TestCompletionRetry`、`TestCircleSeenAgo`、`TestCircleShot`、`TestCircleAwaySortingCountAndText`、`TestCircleRefreshSendsAwayFlag`、`TestSystemIdleReadout`、`TestEntryNamePrompt`、`TestEntryNamePromptGoneWhenNamed`、`TestCircleCardHasNoNameInput`、`TestCircleNameFromMacAccount`、`TestCircleNameDraftKept`）。
- 怎么点到：English 入口页最下方「一起练」；练习设置里的「我的名字」「不让别人看到我」「别人开始练时提醒我」「有人上线时在顶上提示」。

## English 扔东西

- 文件：`internal/features/english/throw.go`、`internal/features/english/throw_items.go`、`internal/features/english/throw_fx.go`、`internal/features/english/throw_card.go`、`internal/features/english/throw_texts.go`、`internal/features/english/throw_sound.go`、`internal/features/features.go`、`internal/ui/presence.go`、`ui_apps.go`、`ui_main.go`、`internal/appstate/stream.go`、`internal/heyaapi/plugins.go`。
- 测试：`internal/features/english/throw_test.go`、`internal/features/english/throw_v2_test.go`、`internal/ui/presence_test.go`、`internal/features/english/throw_807_test.go`（`TestThrowReceiptExpiresAfterRefresh`、`TestEnglishBasketMenuRepeatsSelectedRecipient`、`TestEnglishCircleHistoryLink`）。
- 怎么点到：English → 一起练卡。

## English 新建课程

- 文件：`internal/features/english/build.go`、`internal/features/english/build_panel.go`、`internal/features/english/model.go`、`internal/features/english/page.go`、`internal/features/english/cards.go`。
- 测试：`internal/features/english/build_test.go`（`TestBuildSubmitAndNetworkRetry`、`TestBuildProgressCompletionAndRetry`、`TestBuildErrorsAndUnsupported`、`TestBuildHiddenDiscardsInFlight`、`TestBuildPollingStops`、`TestBuildShot`）。
- 怎么点到：English → 自由练 → 课程目录下「新建课程」，同栏面板；「关闭」或 Esc 回去；「贴一段英文」「写个场景」「句数」「开始生成」「重试」；场景默认 10 句、可选 8–12，贴英文隐藏句数。

## 设置与首次引导 · 关于你

- 文件：`ui_personal.go`、`ui_settings.go`、`ui_setup.go`、`main.go`、`internal/appstate/personal.go`、`internal/heyaapi/personal.go`、`internal/demo/routes.go`、`internal/demo/world.go`、`ui_task_send.go`。
- 测试：`personal_test.go`、`internal/heyaapi/personal_test.go`（`TestPersonalGuideCanSkipAndShowsUnicodeLimit`、`TestPersonalSettingsSignedContract`、`TestPersonalManagedAndSpecificErrors`、`TestPersonalReloadsOnEntrySettingsRevisionAndConflict`、`TestPersonalDraftSurvivesNameSaveAndSettingsRevision`、`TestPersonalExternalRevisionPreservesBothDraftsAndPromptsBeforeSave`、`TestPersonalBrokenHabitsLeaveNameEditableAndCanReset`、`TestPersonalNameDraftSurvivesHabitsSaveAndUnrelatedRevision`）。
- 怎么点到：⌘, → 通用，页头是「关于你」；朋友首次引导完成连接后，同一表单在配置卡内。

## 工作单

- 文件：`ui_task_orders.go`、`ui_task_order_runs.go`（`orderRunsView`）、`ui_task_header.go`、`internal/heyaapi/orders.go`。
- 测试：`task_orders_test.go`（`TestTaskOrdersDecodeAndFold`、`TestTaskOrdersSummaryAndFold`、`TestTaskOrderScreenshots`、`TestOrderRunScreenshots`）。
- 怎么点到：测试：task_orders_test.go 的 TestTaskOrdersDecodeAndFold、TestTaskOrdersSummaryAndFold 验证解码、收起只有一行汇总、展开列表、再点开正文与 unknown 放行不显示；TestTaskOrderScreenshots 出收起/展开两张离线 PNG。任务 → 展开工作单 → 点运行行查看时间线，`TestOrderRunScreenshots` 输出运行列表和时间线。

## 派单总开关

- 文件：`ui_switches.go`、`ui_settings.go`、`internal/appstate/switches.go`、`internal/heyaapi/switches.go`、`internal/demo/routes.go`。
- 测试：`switches_test.go`、`internal/heyaapi/switches_test.go`（`TestSwitchesSettings`、`TestSettingsSwitchesSignedContract`）。
- 怎么点到：设置 → 通用 → 派单；显示这台电脑名称、主导不动手、隐私遮罩、新任务默认开自动驾驶及范围说明。

## 新建任务模型与运行设备格子

- 文件：`ui_task_options.go`、`ui_model_picker.go`、`ui_task_picker.go`、`ui_task_computer.go`、`internal/heyaapi/task_options.go`、`internal/appstate/computers.go`。
- 测试：`task_here_only_test.go`、`task_options_ui_test.go`（`TestHereOnlyNewTaskCells`、`TestTaskOptionsMenus`、`TestAutoPicksMeteredPinsComputer`、`TestTaskModelMenuThreeColumns`、`TestEmptyTaskOptionsUseLegacySeats`）。
- 怎么点到：新任务 → 模型、运行设备。

## 账号凭据去重

- 文件：`ui_pick_steps.go`、`ui_agents_pick.go`、`ui_task_picker.go`、`ui_task_team.go`。
- 测试：`account_identity_test.go` 的 `TestPickStepsAccountIdentity`、`TestPickStepsAccountIdentityShot`、`TestAccountIdentityDirectMenuDoesNotOfferCLITiers`。
- 怎么点到：设置 → AI → 分工 → 主 Agent，或任务页底部的模型 → 厂商 → 当前模型。

## English 入口和 Ava 声音引导

- 文件：`internal/features/english/cards.go`、`internal/features/english/voice_guide.go`、`internal/features/english/settings.go`、`internal/features/english/texts.go`、`internal/features/english/voice.go`。
- 测试：`internal/features/english/wide_test.go`、`internal/features/english/voice_guide_test.go`。
- 怎么点到：左栏 English；未安装 Ava Premium 时，入口卡显示「打开阅读与朗读设置」和「不再提示」。

## English 练习页照句乐部

- 文件：`internal/features/english/page.go`、`internal/features/english/answer_card.go`、`internal/features/english/memory_card.go`、`internal/features/english/model.go`、`internal/features/english/settings.go`、`internal/features/english/cards.go`、`internal/features/english/texts.go`。
- 测试：`internal/features/english/julebu_test.go`、`internal/features/english/steady_test.go`、`internal/features/english/wide_test.go`、`internal/features/english/english_test.go`、`internal/features/english/apostrophe_test.go`、`apps_test.go`（`TestJulebuStableFrames`、`TestJulebuSentenceWaits`、`TestEnglishPracticeCloseTopRight`、`TestEnglishMemoryCard`）。
- 怎么点到：English → 自由练 → 开始；右栏与独立窗口共用。

## English 读取中能回首页

- 文件：`internal/features/english/page.go`、`internal/features/english/model.go`、`internal/features/english/lessons.go`、`internal/features/english/texts.go`、`ui_task_undo.go`、`ui_tasks.go`、`internal/heyaapi/task_undo.go`、`internal/appstate/task_undo.go`。
- 测试：`internal/features/english/loading_exit_test.go`、`task_undo_test.go`（`TestTaskUndoButtonAndDraft`）。
- 怎么点到：English 右栏在「读取中…」时，下方多一个小按钮「回到首页」（英文 Back to Home，small 样式）；Esc 同样能退出。

## English 课程目录入口

- 文件：`internal/features/english/lesson_card.go`、`internal/features/english/lessons.go`、`internal/features/english/cards.go`、`internal/features/english/typing.go`、`internal/features/english/kit.go`。
- 测试：`internal/features/english/lessons_test.go`、`internal/features/english/kit_test.go`（`TestTaskUndoButtonAndDraft`、`TestTaskUndoStepRefillsDraftAndKeepsEarlierWords`、`TestEnglishEntryMenuSelection`、`TestEnglishPracticeCloseTopRight`、`TestEnglishStoreCloseAndCourseActions`、`TestEnglishCircleHistoryLink`、`TestEnglishNarrowEntryAndPractice`）。
- 怎么点到：English → 自由练 → 课程→ 课；自己做的一组。

## English 按键特效

- 文件：`internal/features/english/key_effect_particles.go`、`internal/features/english/key_effect_draw.go`、`internal/features/english/key_effect_texts.go`、`internal/features/english/key_sparks.go`、`internal/features/english/settings.go`、`internal/features/english/cards.go`、`internal/features/english/page.go`、`internal/features/english/key_shockwave.go`、`internal/features/english/key_shockwave_draw.go`。
- 测试：`internal/features/english/key_effect_frames_test.go`、`internal/features/english/key_sparks_test.go`（`TestKeyEffectFrames`、`TestShockwaveReference`、`TestKeySparkParticles`、`TestKeySparkFramePhysics`、`TestKeyEffectSettingsMigration`、`TestKeySparkShotsAndMotion`）。
- 怎么点到：冲击波 v2：固定浅色版蓝/黄/红/白配色与暖黄→橙→红 heat ramp，速度只放大数量；每 3 个现有按键发环，每到新的 25 答对连击档爆发一次。

## English 按键音、连击音、完成音

- 文件：`internal/features/english/sound.go`、`internal/features/english/sounds/`、`internal/features/english/sounds/keys/english-keys.json`。
- 测试：`internal/features/english/sound_test.go`（`TestBundledRewardSoundsDecode`、`TestMissingRecordedSoundsAreSilent`）、`internal/features/english/english_test.go`。
- 怎么点到：设置 → 声音 → 按键音 / 打错音；按键音提供合成音与随包附带的 8 个 Cherry MX 录音包，默认「轻点」。旧设置选了缺文件的录音包时回到默认。

## 网页演示的音效许可证

- 文件：`web-demo/index.html`、`scripts/build-web-demo.sh`、`resources/Mechvibes-LICENSE.txt`。
- 怎么点到：官网 → 在线体验 → 页脚「Mechvibes MIT License」。

## English 打字小猫

- 文件：`internal/features/english/cat.go`、`internal/features/english/cat_keys.go`、`internal/features/english/cat_draw.go`、`internal/features/english/cat_art.go`、`internal/features/english/model.go`、`internal/features/english/page.go`、`internal/features/english/settings.go`、`internal/features/english/cards.go`、`internal/features/english/texts.go`。
- 测试：`internal/features/english/cat_test.go`、`apps_test.go`、`internal/features/english/lessons_test.go`（`TestCatArt`、`TestCatPaws`、`TestCatSetting`、`TestCatKeyboard`、`TestCatTapTiming`、`TestCatKeycaps`、`TestCatFaces`、`TestCatSitsStillWhenIdle`、`TestCatWrongKey`、`TestCatTapsAndKeepsItsLane`、`TestCatLaneInTheOldHeight`、`TestEnglishPackSource`、`TestEnglishMemoryCard`、`TestInvalidCustomSizeReturnsToEntry`、`TestAgentsModelWithoutSeatStaysReadable`、`TestAgentsEffortDisabledWithoutSeatAndDuringSwitch`、`TestAgentsQuotaRequiresEveryEnabledAccount`）。
- 怎么点到：English 练习页，格子区下方、工具栏上方一条小猫道，右侧一只上半身贴纸黑猫坐在真实 60% 小键盘后面；设置 → 手感 →「打字小猫」默认开。

## English 更多课程

- 文件：`internal/features/english/store.go`、`internal/features/english/store_panel.go`、`internal/features/english/lesson_card.go`、`internal/features/english/cards.go`、`internal/features/english/page.go`、`internal/features/english/texts.go`、`internal/features/english/model.go`。
- 测试：`internal/features/english/store_test.go`、`internal/features/english/sentence_next_test.go`（`TestStoreActionsRetryConfirmationAndEmpty`、`TestEnglishStoreCloseAndCourseActions`、`TestStoreRefreshFailureDoesNotRepeatMutation`、`TestStoreRequestsDoNotOccupyPracticeQueue`、`TestStoreMutationFailureRefreshesList`、`TestStoreRemovalPersistsFallback`、`TestStoreEmptyGuideRequiresSuccessfulCatalog`、`TestAgentsAccountLoginBadgeOnlyWhenKnown`、`TestAgentsDefaultAliasSummary`、`TestAgentsEnglishAndShots`）。
- 怎么点到：点法：English → 自由练 → 课程下拉最后「更多课程…」；空目录直接点「去挑一门课」。

## 控件动效

- 文件：`ui_dialog.go`、`ui_task_plan.go`、`internal/ui/kit/motion.go`、`internal/ui/kit/tokens_gen.go`。
- 测试：`ui_motion_test.go`（`TestButtonPressFeedback`、`TestPlanCompletionFeedback`）。
- 怎么点到：`internal/ui/kit/motion.go` 的 `PressFeedback`：outline/quiet/retry/accent/primary/icon 与 `internal/ui/kit/dialog.go` 的 `DangerButton` 共用；按下 100ms 到 0.97，松手用质量 1、刚度 260、阻尼 20 的弹簧回到 1，Reduce Motion 恒为 1。

## 统一设计底层

- 文件：`internal/ui/kit/tokens_gen.go`、`internal/ui/kit/theme.go`。
- 测试：`agents_shot_test.go`（`TestAgentsEnglishAndShots`）。
- 怎么点到：默认暖色主题由../design/tokens.json 生成 internal/ui/kit/tokens_gen.go（映射在 `warmPalette`），命令：python3 scripts/generate-tokens.py。

## Agent 朋友配置回归

- 文件：`ui_agents_pick.go`、`ui_pick_steps.go`、`ui_ais.go`。
- 测试：`agents_account_choices_test.go`（`TestAgentFriendPickerShowsToolAndDefaultMaker`、`TestAgentPickerKeepsEachToolAccountSelectable`、`TestAgentPausedAccountDeleteAndReasons`、`TestAgentAccountReferenceLabels`）。
- 怎么点到：设置 → AI → 分工选模型，或进入 Agent 账号操作菜单。

## 确认框规范

- 文件：`ui_dialog.go`、`internal/appstate/stream.go`、`internal/heyaapi/sse.go`、`ui_setup.go`。
- 测试：`dialog_variants_test.go`、`setup_test.go`、`internal/appstate/api_version_test.go`、`internal/heyaapi/api_version_test.go`（`TestQuestionVariants`、`TestDangerQuestionLocalized`、`TestCloseTaskReturnClosesTask`、`TestSetupShowsUnsupportedBackend`、`TestOpenSessionReadsAgainAfterVersionAgreed`、`TestNewerBackendSaysUpdateTheApp`）。
- 怎么点到：接口版本提示：internal/appstate/stream.go 首次载入与 internal/heyaapi/sse.go 重连前核对 /api/status 的 apiMajor，版本不兼容直接显示 Note，不进入断线静默窗口；已知不兼容时关闭状态层业务 API，连接循环继续检查更新后的后台。

## Heya 预览 · 设置隔离

- 文件：`scripts/build-preview.sh`、`internal/features/features.go`、`ui_devices.go`、`ui_settings_shortcuts.go`。
- 测试：`settings_preview_test.go`、`internal/flavor/flavor_test.go`（`TestSettingsPreviewEditsLikeHeya`、`TestPreviewDeviceNameIsDistinct`）。
- 怎么点到：打开 Heya 预览 → 设置。

## 预览版设置与登录

- 文件：`ui_settings_theme.go`、`ui_task_header.go`、`session_files.go`。
- 测试：`settings_preview_test.go`、`session_files_test.go`、`settings_shots_test.go`（`TestSettingsPreviewShowsModals`、`TestSettingsPreviewEditsLikeHeya`、`TestSessionFilesFlavorIsolation`、`TestSettingsPagesShots`）。
- 怎么点到：打开 Heya 预览 → 设置 → 登录。

## 统一模型选择器

- 文件：`ui_model_picker.go`、`ui_pick_steps.go`、`ui_task_options.go`、`model_prefs_file.go`、`model_prefs.go`、`ui_task_team.go`。
- 测试：`model_picker_test.go`、`picker_screen10_test.go`（`TestModelPickerKeepsMakersApart`、`TestModelPickerFindsStarsAndRemembers`、`TestModelPickerWithoutPrefs`、`TestPickerRowsSayReadsSourcesAndReopen`）。
- 怎么点到：叫什么：选模型的弹层，统一设计 AI 设置屏 10。

## 要事三段

- 文件：`ui_highlights_frame.go`、`ui_main.go`、`shortcuts.go`、`app_menu.go`、`ui_settings_shortcuts.go`。
- 测试：`today_test.go`、`review_test.go`、`review_pages_test.go`、`outputs_test.go`、`research_test.go`、`github_test.go`、`shortcuts_test.go`（`TestReviewTodos`）。
- 怎么点到：叫什么：要事页头右边的分段 要处理· 今天· 成果。

## 供应商去重

- 文件：`ui_ai_provider_faults.go`、`ui_ai_provider_legacy.go`、`internal/appstate/provider_legacy.go`。
- 测试：`ai_provider_faults_test.go`、`ai_provider_dupes_test.go`（`TestAIProviderLastFault`、`TestAIProviderNoFaultFromOlderHeya`、`TestAIProvidersGroupedLegacy`、`TestAIProvidersGroupedAgentPausesAndFailure`、`TestAIProvidersGroupedOldAccountsFailure`、`TestAIProvidersLegacyWaitsForBothSources`、`TestAIProvidersGroupedMissingMemberStillToggles`）。
- 怎么点到：设置 → AI → 供应商的「…· 上次使用时发现」：ui_ai_provider_faults.go 的 aiFaultFor 按名录条目找号的 fault。

## 分工第一层

- 文件：`ui_ai_page.go`、`ui_agents_connect.go`、`ui_agents_division.go`、`ui_ai_add.go`、`ui_ai_providers.go`、`internal/appstate/providers.go`、`internal/heyaapi/providers.go`、`ui_ai_provider_sync.go`、`ui_ai_provider_accounts.go`、`ui_ai_provider_detail.go`、`locales/zh-Hans.json`、`locales/en.json`、`locales/catalog_gen.go`、`ui_ai_provider_migration.go`、`internal/pages/division/page.go`、`ui_division_host.go`。
- 测试：`agents_connect_test.go`、`agents_division_test.go`、`agents_division_regression_test.go`、`ai_main_metered_test.go`、`ai_provider_migration_test.go`、`internal/heyaapi/providers_test.go`、`type_tiers_test.go`、`ai_provider_sync_test.go`、`internal/heyaapi/provider_sync_test.go`（`TestDivisionConnectKeyInPlace`、`TestDivisionConnectBackClearsSecret`、`TestDivisionFirstChoiceAndReminderPersists`、`TestDivisionShowsCheckSuggestion`、`TestDivisionMakerWarningAndUsageIdentity`、`TestDivisionAPIAccountSurvivesLocalSignOut`、`TestDivisionConnectionIgnoresUnrelatedCredential`、`TestDivisionBackupConnectKeepsPrimary`、`TestDivisionCorruptPreferences`、`TestDivisionNoPreferencePath`、`TestDivisionSummaryPluralEnglish`、`TestDivisionInheritedReviewSameMaker`、`TestAIPageSaysMainWillBeMetered`、`TestAIProviderMigrationRetry`、`TestAIUsageUnsupported`、`TestAIAddNeedsNoMagpie`、`TestProviderMigrationContract`、`TestTypeTiers`、`TestAIProviderSyncStates`、`TestAIProviderSyncConfirmationActions`、`TestAIProviderSyncArchivesUnboundDeletionAcrossRestart`、`TestAIProviderSyncRetry`、`TestAIProviderSyncRetryFailure`、`TestAIProviderElsewhereLogin`、`TestAIProviderSyncBlockedAndOldBackend`、`TestAIProviderSyncEnglishAndUnknownReasons`、`TestProviderSyncContract`、`TestProviderSyncRetryContract`）。
- 怎么点到：设置 → AI 直接显示 agentsDivisionSegment，没有四个平级分段。异厂商把关建议在分工上方，可点「好」或「不用」。供应商列表的「待确认」行可点「删除这条」确认删除本机副本，或点「保留隔离」处理仅有远端记录的条目。无法确认本机绑定或世代的旧删除显示原 UID，可点「保留本机账户并归档这条旧删除」。

## 细节普查第 3 批（对齐、挤压、折行）

- 文件：`ui_highlights_frame.go`。
- 测试：`composer_bar_line_test.go`、`menu_floor_test.go`、`picker_other_test.go`。
- 怎么点到：左栏任务行：图钉和未读点放在标题后面、时间前面，标题都从同一处开始。

## 细节普查第 4 批（用词、标点、英文漏出）

- 文件：`ui_task_options.go`。
- 测试：`cjk_spaces_test.go`。
- 怎么点到：设置各页、输入框与任务列表，分别切换中文和英文查看。

## 细节普查第 5 批（组件一致）

- 文件：`ui_switches.go`、`ui_personal.go`、`ui_cloud.go`、`ui_cloud_link.go`、`ui_agents_list.go`、`ui_ai_provider_detail.go`、`ui_ais.go`。
- 测试：`settings_shots_test.go`（`TestSettingsPagesShots`）。
- 怎么点到：左栏图标：关闭、停下的任务用描边圆里一个小方块，不再和做完的圆勾一样；看过的完成会话用任务的圆勾，没看过的仍是陶土色方块，和没看过的任务一样。

## 字号 7 档、标签一种（统一设计稿）

- 文件：`ui_completion.go`、`shortcuts_runtime.go`。
- 测试：`type_tiers_test.go`、`window_keys_test.go`（`TestTypeTiers`）。
- 怎么点到：字号：文字一律用 7 档常量，按统一设计稿的对照表就近归档；主题默认字号和 Markdown 正文都是 13。

## ⌘K 搜工作记录

- 文件：`ui_find.go`、`internal/appstate/review.go`、`ui_find_modal.go`、`main.go`。
- 测试：`find_records_test.go`。
- 怎么点到：⌘K，只在 heya 本机的 Mac 上有；工作记录、工作记录 · N、只有工作记录命中、只能在这里看。

## Windows 朋友版安装与卸载

- 文件：`scripts/installer-windows.nsi`、`cmd/heyahost/main_windows.go`、`cmd/heyahost/remove_windows.go`。
- 测试：`cmd/heyahost/release_test.go`、`cmd/heyahost/remove_windows_test.go`，仓库根 `test/windows-installer.test.ts`。
- 怎么点到：双击安装 EXE；从「已安装的应用」进入卸载，选择是否同时删除数据。桌面仍在运行时，从系统托盘退出 Heya，再点「重试」继续卸载，也可点「取消」退出。若提示有程序占用文件，关闭弹窗所列程序后重试。安装时自启未设置成功，打开桌面时会提示补装。

## Windows 首次引导

- 试用到期时，`windowsPairConnected` 停止推进自动配对后的引导，见 `cloud_activation_windows_test.go`（`TestCloudTrialDeadlineStopsWindowsPairConnected`）。
- 入口：`ui_main.go` 登录后进入 `ui_windows_setup_windows.go` 的 `windowsSetupView`。依次点检查这台电脑、安装引导工具、初始化 Heya、启动 Heya 后台、连接这台电脑。工具安装逐项显示进度，连接后自动列出已有的主聊天账号，也可以添加供应商。试发第一条消息后自动检查回复。已完成的试发在配置升级后继续有效。模型服务报错时显示原因，可重发试发消息或换账号。五分钟未收到回复或查不到状态时，点重发继续查询原消息。
- 登录后自动恢复本机配对。已登录且本机配对失效时，点「连接这台电脑」会尝试换本机钥匙并接通当前账号。
- 测试：`internal/firstrun/windows_test.go`（`TestWindowsRoundResendKeepsUnconfirmedClientID`）、`cloud_windows_switch_test.go`（`TestWindowsDeviceCodeAndRevokedKeyRecoverLocalPairing`）。
- `ui_windows_setup_other.go` 保留其他平台原有引导入口；`ui_starters.go` 在 Windows 上隐藏依赖 macOS 系统目录的两个示例。
- Windows 设置不显示 macOS 的系统权限页（`ui_settings.go`）。
- 测试：`TestParseWindowsSetupStatus`、`TestWindowsLocateInstalledEngine`、`TestWindowsCatalogDoesNotRenderMacCopy`。

「需要你」的原因和操作在任务顶行与子任务看板。要事告警可打开任务、复制完整的 Claude 登录命令或重新检测。通知使用实际原因，锁定任务用通用标题。对应 `ui_task_header.go`、`ui_task_board.go`、`internal/pages/highlights/page.go`、`ui_highlights.go`、`ui_tray.go`。

## 任务自动驾驶与日报

- 文件：`ui_autopilot.go`、`ui_tasks.go`、`ui_task_options.go`、`ui_main.go`、`ui_highlights_frame.go`、`ui_task_columns.go`、`ui_task_groups.go`、`internal/heyaapi/autopilot.go`、`internal/appstate/autopilot.go`。
- 怎么点到：新任务选项勾选「自动驾驶」，任务页切换开关并查看「自动放行」。要事页头点描边按钮「自动驾驶日报」。在「做完的」点证据按钮查看该任务的成果，或勾选任务后点「关闭所选」；点「卡住」或「失败」栏的描边任务按钮可打开任务。
