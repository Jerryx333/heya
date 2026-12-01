# 界面子包与页面接口

- `internal/ui/kit` 放主题和生成的设计令牌、图标、动效、菜单、对话框样式、设置卡片等通用界面件。Kit 可依赖 mygo 和 `locales`。
- `internal/pages/<页>` 放 Heya 内建页面。页面定义自己的窄 `Host`，用页面意图命名操作，例如 `OpenTask`，由外壳实现座位、模型和窗口切换。主包持有 `*Page` 并传入适配器。页面持有私有表单，`View` 接收该页的只读快照，其他窗口接点按需提供，例如 `Segment`、`Modals`、`Left`。需要后台工作时走 `Host.Run`。Host 每个方法注明在哪个线程调用，有回调的也注明在哪个线程执行回调。
- 页面可用标准库、mygo、`internal/appstate`、`internal/heyaapi`、Kit 和 `locales`。只有主包外壳可引用页面，页面之间通过外壳协调。功能模块沿用 `internal/features` 原有边界。
- 外壳集成测试留在主包，用已有 `testAPI` 和 `newTestApp`。纯函数、页面内部状态和可用假 Host 驱动的交互放在对应页面包。
- `internal/pages/boundary_test.go` 查依赖方向。字号守卫扫主包、Kit 和页面。功能地图、提交钩子与设置页登记守卫识别这两层的非测试界面源文件。界面文字与文件行数检查覆盖整个 Mac 源码树。

## 界面守则

- **能点的看得出能点**。按钮要有框或底色，沿用 Kit 的 `OutlineButton`、`PrimaryButton` 或现有的 `chipButton` 一类控件。链接式「查看」、行尾小操作等无框做法须在 `TestButtonsLookClickable` 中逐调用点登记理由。灰字 `QuietButton` 仅用于符号图标（✕、‹、›），紧凑行内的文字操作用 Kit 的 `CompactOutlineButton`（上下 4、左右 12 点），和行尾图标垂直居中。同排已有 `PrimaryButton` 或 `OutlineButton` 时，次要按钮统一用 `OutlineButton`。描边按钮的内边距由 Kit 统一设置，调用点不得覆盖。跳转或展开用主色文字链接 `AccentTextButton`。
- **关键信息不截断**。名字、模型和入口标题应换行或用能区分的短名。仅长路径和长正文可用「…」，悬停显示全文，按截图用例逐张验收。「我的设备」说明在标题下方换行，标题栏给「刷新」保留空间。
- **界面文字不写死标点**。拼接界面列表时用 `locales.CommonListSeparator()` 等本地化词条。 `TestNoHardcodedListPunctuation` 检查 `strings.Join` 和用加号写死中英文分隔符的拼接。
- **小窗放大主要内容可见**。最小窗口在 200% 放大时，输入、发送和主按钮须在首屏，次要说明可滚动，按截图用例逐张验收。

界面守则：`ui_rules_test.go` 的 `TestButtonsLookClickable` 和 `TestNoHardcodedListPunctuation` 检查 `QuietButton` 仅显示 ✕、‹、›、无框按钮是否登记理由、描边按钮是否覆盖 Kit 内边距，以及界面拼接是否写死分隔符，范围同字号守卫。关键信息和最小窗口 200% 放大由各页截图用例验收。「我的设备」说明在标题下换行；`TestCloudSuggestedEmail`、`TestCloudAccountTab` 和 `TestDivisionFirstChoiceAndReminderPersists` 检查同排按钮的无障碍高度，`TestSkillInstalledShots` 输出技能清单和添加表单的浅深色截图。

| 原名 | 现名 |
| --- | --- |
| `palette`、`heyaTheme`、`themes` | `kit.Palette`、`kit.HeyaTheme`、`kit.Themes`。字段首字母大写，例如 `inkStrong` → `InkStrong` |
| `colors`、`usePalette`、`themeIndex`、`activeTheme` | `kit.Colors`、`kit.UsePalette`、`kit.ThemeIndex`、`kit.ActiveTheme()` / `kit.SetActiveTheme(index)` |
| `neutral`、`warmPalette`、`darkTheme`、`strongInk`、生成的 `token*` | Kit 内原名 |
| `radiusBox`、`radiusControl` | `kit.RadiusBox`、`kit.RadiusControl` |
| `fontCaption`、`fontBody`、`fontEmphasis`、`fontSection`、`fontTitle`、`fontDisplay`、`fontNumber` | `kit.FontCaption`、`kit.FontBody`、`kit.FontEmphasis`、`kit.FontSection`、`kit.FontTitle`、`kit.FontDisplay`、`kit.FontNumber` |
| `outlineButton`、`quietButton`、`retryButton`、`accentTextButton`、`primaryButton`、`iconButton` | `kit.OutlineButton`、`kit.QuietButton`、`kit.RetryButton`、`kit.AccentTextButton`、`kit.PrimaryButton`、`kit.IconButton` |
| `fieldInput`、`fieldArea`、`insetRing`、`monoText`、`dot`、`tagText`、`tag` | `kit.FieldInput`、`kit.FieldArea`、`kit.InsetRing`、`kit.MonoText`、`kit.Dot`、`kit.TagText`、`kit.Tag` |
| `ui_icons.go` 的 `icon*`；`ui_theme.go` 的 `iconCross`、`removeBadge`；`ui_settings_nav.go` 的 `svg` | `kit.Icon*`；`kit.IconCross`、`kit.RemoveBadge`；`kit.Svg` |
| `heyaMenu`、`heyaMenuItem`、`menuOn`、`menuBlink`、`menuFadeOut` | `kit.Menu`、`kit.MenuItem`、`kit.MenuOn`、`kit.MenuBlink`、`kit.MenuFadeOut` |
| `m.st.afterClose`、`chipMenu`、`menuFloor` | `m.AfterClose(fn)`、`kit.ChipMenu`、`kit.SetMenuFloor(width)`。定位辅助函数留在 Kit 内 |
| `pressFeedback`、`controlSpring` | `kit.PressFeedback`、`kit.ControlSpring` |
| `question`、`themedDialog`、`shadowColor`、`dangerButton`、`cancelLabel` | `kit.Question`（字段首字母大写）、`kit.ThemedDialog`、`kit.ShadowColor`、`kit.DangerButton`、`kit.CancelLabel` |
| `settingsSection`、`settingsSegment`、`settingsMenuAction`、`settingsMenuDanger` | `kit.SettingsSection`、`kit.SettingsSegment`、`kit.SettingsMenuAction`、`kit.SettingsMenuDanger` |
| `agentMenuItem`、`agentMenuItemTip`、`agentMenuItemInk` | `kit.AgentMenuItem`、`kit.AgentMenuItemTip`、`kit.AgentMenuItemInk` |
| `navRule`、`navGroup`、`foldChevron`、`errorRow`、`errorRowWith`、`errorParts`、`teamText`、`fallback` | `kit.NavRule`、`kit.NavGroup`、`kit.FoldChevron`、`kit.ErrorRow`、`kit.ErrorRowWith`、`kit.ErrorParts`、`kit.TeamText`、`kit.Fallback` |
| `skeletonShape`、`skeletonTimeline`、`skeletonList`、`skeletonDoc` | `kit.SkeletonShape`、`kit.SkeletonTimeline`、`kit.SkeletonList`、`kit.SkeletonDoc` |
| `cloudUsersView`、`cloudUsersTab`、`refreshCloudUsers` | `cloudusers.Page`、`Page.View`、`Page.Refresh` |
| `permissionsTab`、`privacyGuideView` | `permissions.Page.View`、`Page.GuideView`（外壳仍管理原生小窗） |
| `githubPane`、`githubDay` | `github.Page.View`、页面私有日期状态 |
| `skillForm`、`a.skillsPage`、`a.skillsSegment`、技能详情与确认弹窗 | 技能包私有 `form`、`Page.View`、`Page.Segment`、`Page.Modals` |

技能页（`skills`）、设置「所有用户」名单（`cloudusers`）、设置权限（`permissions`）、体检和反馈（`checkup`）、工具箱的本机区块与所有电脑页（`toolkit`）、全部待办（`todos`）、今天（`today`）、AI 的用量（`usage`）、供应商列表布局（`providers`）和分工页面布局（`division`）、通用的外观与语言（`appearance`）和快捷键区块（`shortcuts`）、设备和账号的布局与连接区块（`devices`）、要事的「要处理」内容（`highlights`）以及成果中的文件（`outputs`）、调研（`research`）、项目（`projects`）与 GitHub 精选（`github`）在各自子包。邀请码的生成、复制与云账号签名仍在主包，向名单页查询使用者的显示名。云账号登录、设备主机切换与权限的系统接线（含原生授权引导窗口）、通用的本机偏好、体检动作与反馈传输、AI 账号操作与分工选择器，以及主窗口其余各页仍在主包。后续按各页实际依赖迁移，原生窗口、跨页导航和共享操作由外壳承接。

第二期逐页迁移：

1. 从功能地图找入口、弹窗、离页动作和相关测试。把现有外壳依赖写成该页的 Host 方法。
2. 把表单连同视图移入子包。样式和通用控件直接用 Kit，窗口和后台调度经适配器延用外壳的实现。
3. 适配器放在主包的 `ui_<页>_host.go`，类型叫 `<页>Host`。在 `ui_pages.go` 的 `newPages` 里写 `a.<页> = <页>.New(<页>Host{a})` 并接好绘制与弹窗。离页时调用页面的 `Left()`，参照 `ui_settings_window.go` 中 `settingsModals` 对技能页的接线，在离页分支取消未完成的预览。集成测试用真实外壳验证路径，页面测试用假 Host 检查交互和状态。
4. 更新功能地图及相关规格，跑原生和 wasm 构建、静态检查与离线测试，并对比迁移前后的截图。
