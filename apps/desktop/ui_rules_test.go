package main

import (
	"bytes"
	"go/ast"
	"go/format"
	"go/parser"
	"go/token"
	"io/fs"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
)

// 和 TestTypeTiers 同范围。词条在 locales，English 在 internal/features，
// 两者都在扫描范围外。
func inspectUISource(t *testing.T, inspect func(string, *token.FileSet, *ast.File)) {
	t.Helper()
	files, err := filepath.Glob("*.go")
	if err != nil {
		t.Fatal(err)
	}
	for _, dir := range []string{"internal/ui/kit", "internal/pages"} {
		err := filepath.WalkDir(dir, func(path string, entry fs.DirEntry, err error) error {
			if err == nil && !entry.IsDir() && strings.HasSuffix(path, ".go") {
				files = append(files, path)
			}
			return err
		})
		if err != nil {
			t.Fatal(err)
		}
	}
	for _, name := range files {
		if strings.HasSuffix(name, "_test.go") {
			continue
		}
		fset := token.NewFileSet()
		file, err := parser.ParseFile(fset, name, nil, parser.ParseComments)
		if err != nil {
			t.Fatal(err)
		}
		inspect(filepath.ToSlash(name), fset, file)
	}
}

func sourceText(fset *token.FileSet, node ast.Node) string {
	var out bytes.Buffer
	if err := format.Node(&out, fset, node); err != nil {
		panic(err)
	}
	return strings.Join(strings.Fields(out.String()), " ")
}

func textLiteral(expr ast.Expr) string {
	if literal, ok := ast.Unparen(expr).(*ast.BasicLit); ok && literal.Kind == token.STRING {
		value, _ := strconv.Unquote(literal.Value)
		return value
	}
	return ""
}

func TestNoHardcodedListPunctuation(t *testing.T) {
	inspectUISource(t, func(_ string, fset *token.FileSet, file *ast.File) {
		// 仅同一行带理由的 ui-punctuation:non-display 注释可豁免非显示用途，
		// 比如日志或发给后台的协议字符串。这里不追踪数据最终流向。
		exempt := make(map[int]bool)
		for _, group := range file.Comments {
			for _, comment := range group.List {
				prefix, rest, _ := strings.Cut(comment.Text, "ui-punctuation:non-display ")
				if strings.TrimSpace(prefix) == "//" && strings.TrimSpace(rest) != "" {
					exempt[fset.Position(comment.Slash).Line] = true
				}
			}
		}
		check := func(expr ast.Expr) {
			pos := fset.Position(expr.Pos())
			sep := textLiteral(expr)
			switch strings.TrimSpace(sep) {
			case "、", "，", "；", "：", ",", ";":
				if !exempt[pos.Line] {
					t.Errorf("%s: 拼接写死了分隔符 %q，请用 locales.CommonListSeparator() 等本地化词条", pos, sep)
				}
			}
		}
		ast.Inspect(file, func(node ast.Node) bool {
			switch expr := node.(type) {
			case *ast.CallExpr:
				if selector, ok := expr.Fun.(*ast.SelectorExpr); ok && selector.Sel.Name == "Join" && len(expr.Args) == 2 {
					if pkg, ok := selector.X.(*ast.Ident); ok && pkg.Name == "strings" {
						check(expr.Args[1])
					}
				}
			case *ast.BinaryExpr:
				if expr.Op == token.ADD {
					check(expr.X)
					check(expr.Y)
				}
			case *ast.AssignStmt:
				if expr.Tok == token.ADD_ASSIGN {
					for _, rhs := range expr.Rhs {
						check(rhs)
					}
				}
			}
			return true
		})
	})
}

// 识别纯文字 Kit 按钮（含迁移前的名字）和 ButtonBase 的直接调用链。
// 不推断变量颜色的透明度、跨语句或封装内的样式，也不识别任意可点击容器。
// 连续调用链有显式框/底色即通过，纯交互态样式（如 Hover）不算。
func TestButtonsLookClickable(t *testing.T) {
	used := make(map[string]bool)
	inspectUISource(t, func(path string, fset *token.FileSet, file *ast.File) {
		parents := make(map[ast.Node]ast.Node)
		ast.PreorderStack(file, nil, func(node ast.Node, stack []ast.Node) bool {
			if len(stack) > 0 {
				parents[node] = stack[len(stack)-1]
			}
			return true
		})
		ast.PreorderStack(file, nil, func(node ast.Node, stack []ast.Node) bool {
			call, ok := node.(*ast.CallExpr)
			if !ok {
				return true
			}
			name := ""
			switch fun := call.Fun.(type) {
			case *ast.Ident:
				name = fun.Name
			case *ast.SelectorExpr:
				name = fun.Sel.Name
			}
			switch name {
			case "CompactOutlineButton", "OutlineButton":
				for next := range buttonModifiers(call, parents) {
					if next.Fun.(*ast.SelectorExpr).Sel.Name == "Padding" {
						t.Errorf("%s: %s 的内边距由 Kit 统一设置", fset.Position(next.Pos()), name)
					}
				}
			case "quietButton", "accentTextButton", "QuietButton", "AccentTextButton", "ButtonBase":
				if name == "QuietButton" || name == "quietButton" {
					if len(call.Args) < 2 {
						t.Errorf("%s: QuietButton 缺少可见符号", fset.Position(call.Pos()))
						return true
					}
					switch textLiteral(call.Args[1]) {
					case "✕", "‹", "›":
					default:
						t.Errorf("%s: QuietButton 只允许 ✕、‹、›，可见文字须使用描边按钮或主色链接", fset.Position(call.Pos()))
						return true
					}
				}
				label, faced := buttonChain(fset, call, parents)
				if faced {
					return true
				}
				if name != "ButtonBase" && len(call.Args) > 1 {
					label = sourceText(fset, call.Args[1])
				}
				fn := "<包级>"
				for i := len(stack) - 1; i >= 0; i-- {
					if decl, ok := stack[i].(*ast.FuncDecl); ok {
						fn = decl.Name.Name
						break
					}
				}
				key := strings.TrimSpace(path + ":" + fn + " " + name + " " + label)
				if flatButtonReasons[key] == "" || used[key] {
					t.Errorf("%s: 能点的要有框或底色，或登记理由（%s）", fset.Position(call.Pos()), key)
				}
				used[key] = true
			}
			return true
		})
	})
	for key := range flatButtonReasons {
		if !used[key] {
			t.Errorf("%s: 没找到登记的无框按钮，请更新登记", key)
		}
	}
}

func buttonModifiers(call *ast.CallExpr, parents map[ast.Node]ast.Node) func(func(*ast.CallExpr) bool) {
	return func(yield func(*ast.CallExpr) bool) {
		for {
			receiver := ast.Node(call)
			for {
				wrapped, ok := parents[receiver].(*ast.ParenExpr)
				if !ok {
					break
				}
				receiver = wrapped
			}
			selector, ok := parents[receiver].(*ast.SelectorExpr)
			if !ok || selector.X != receiver {
				return
			}
			call, ok = parents[selector].(*ast.CallExpr)
			if !ok || call.Fun != selector || !yield(call) {
				return
			}
		}
	}
}

func buttonChain(fset *token.FileSet, call *ast.CallExpr, parents map[ast.Node]ast.Node) (label string, faced bool) {
	var border, background bool
	for call := range buttonModifiers(call, parents) {
		switch call.Fun.(*ast.SelectorExpr).Sel.Name {
		case "Label":
			if len(call.Args) == 1 {
				label = sourceText(fset, call.Args[0])
			}
		case "Border", "BorderStartWidth", "BorderEndWidth", "BorderTopWidth", "BorderBottomWidth":
			if len(call.Args) > 0 {
				width, err := strconv.ParseFloat(sourceText(fset, call.Args[0]), 64)
				border = err != nil || width > 0
			}
		case "Background":
			if len(call.Args) == 1 {
				color := sourceText(fset, call.Args[0])
				background = color != "ui.Color{}" && color != "ui.Transparent"
			}
		}
	}
	return label, border || background
}

// 按文件、函数、构造器和标签登记。一个条目只准许一个调用点。
var flatButtonReasons = map[string]string{
	"nav_folds.go:foldHeading ButtonBase":                                                                      "侧栏分组标题带展开指示，整行是折叠热区",
	"pins.go:markErrorLine ButtonBase locales.PinsDismiss()":                                                   "提示行附关闭图标，热区扩至整条提示",
	"ui_agents.go:agentsSegmentBar ButtonBase locales.AgentsSegSwitchLabel(segment.label)":                     "分段标签靠选中样式区分页签",
	"ui_agents.go:agentChoiceItem ButtonBase locales.AgentsPick(label)":                                        "弹出选择列表中的选项",
	"ui_agents_backups.go:agentBackupRowBody ButtonBase locales.AgentsBackupAction(title, i+1, label)":         "后备顺序行尾的图标操作",
	"ui_agents_connect.go:agentConnectPanel AccentTextButton locales.AiConnectBack()":                          "返回上一步的导航链接",
	"ui_agents_detail.go:agentToolDetail AccentTextButton locales.SettingsNavAgents()":                         "回到 AI 列表的面包屑",
	"ui_agents_detail.go:agentModelRow ButtonBase locales.AgentsModelRowActions(model.Label)":                  "模型名是打开行操作的入口，和右侧型号控件排在同一行",
	"ui_agents_detail.go:agentModelRow ButtonBase locales.AgentsModelMenuLabel(model.Label)":                   "禁用的省略号占位，无法触发操作",
	"ui_agents_detail.go:dotsMenu ButtonBase label":                                                            "行尾省略号表示更多菜单",
	"ui_agents_list.go:agentsListSegment ButtonBase label":                                                     "账号分组标题带折叠指示",
	"ui_agents_list.go:agentToolRow ButtonBase locales.AgentsToolDetails(agent.Label)":                         "整行账号名称用于打开详情",
	"ui_ai_add.go:aiSubscriptionGroup ButtonBase s.name":                                                       "订阅选择卡的背景及边框在 InsetRing 外设置",
	"ui_ai_add.go:aiPresetGroup AccentTextButton label":                                                        "显示或收起更多预设的链接",
	"ui_ai_add.go:aiPresetTile ButtonBase item.Name":                                                           "预设卡的背景及边框在 InsetRing 外设置",
	"ui_ai_page.go:aiTab AccentTextButton locales.AgentsSegDivision()":                                         "跳到分工页的链接",
	"ui_ai_page.go:aiTab AccentTextButton locales.AiManageLink()":                                              "跳到 AI 管理页的链接",
	"ui_ai_provider_detail.go:aiProviderDetailPage AccentTextButton locales.AiSegProviders()":                  "回到供应商列表的面包屑",
	"ui_ai_subscription_detail.go:aiSubscriptionPage AccentTextButton locales.AiSegProviders()":                "回到供应商列表的面包屑",
	"ui_apps.go:appsGroup ButtonBase":                                                                          "应用清单的整行入口，键盘焦点有描边",
	"ui_attach.go:attachStrip ButtonBase locales.AttachView(item.name)":                                        "用附件缩略图本身作为预览入口",
	"ui_attach.go:thumbTile ButtonBase locales.AttachViewImage(fmt.Sprint(n + 1))":                             "用图片缩略图本身作为预览入口",
	"ui_chat.go:chatBar AccentTextButton locales.ChatEarlier()":                                                "加载更早消息的列表链接",
	"ui_chat.go:taskBlock ButtonBase":                                                                          "聊天内嵌任务清单的整行入口",
	"internal/pages/toolkit/local.go:Local AccentTextButton locales.SettingsToolboxEvery()":                    "跳到各台电脑的工具详情",
	"internal/pages/checkup/page.go:feedbackSection AccentTextButton locales.SettingsFeedbackShowPayload()":    "发送前查看反馈内容的链接",
	"ui_cloud.go:cloudMethods AccentTextButton locales.CloudApproveSignedInMac()":                              "说明里备用的设备登录链接",
	"ui_cloud.go:cloudCode AccentTextButton locales.CloudChangeEmail()":                                        "改邮箱链接",
	"ui_cloud.go:cloudCode AccentTextButton locales.CloudResend()":                                             "重发验证码链接",
	"ui_cloud.go:cloudApprove ButtonBase locales.CloudApproveDevice()":                                         "展开设备批准表单的标题带箭头",
	"ui_composer.go:menuField ButtonBase label + \" · \" + value":                                              "选择项的框和底色在 InsetRing 外设置",
	"ui_composer.go:menuItem ButtonBase":                                                                       "弹出菜单中的整行选项",
	"ui_conversation.go:conversationBlockView ButtonBase locales.ConversationThinking()":                       "思考折叠标题带展开指示",
	"ui_conversation.go:conversationBlockView ButtonBase label":                                                "工具输出折叠标题带展开指示",
	"ui_conversation.go:pastedImages ButtonBase locales.ConversationView(label)":                               "聊天中的图片本身是预览入口",
	"ui_conversation.go:attachedFiles ButtonBase locales.ConversationView(name)":                               "聊天中的附件缩略图是预览入口",
	"internal/pages/devices/page.go:connAdvancedRows ButtonBase locales.DevicesAdvanced()":                     "高级设置的折叠标题带箭头",
	"ui_dispatch_activity.go:childDispatchActivity ButtonBase text":                                            "父任务记录中跳到子任务的整行入口",
	"ui_find_modal.go:findSide ButtonBase locales.FindModalJumpLabel(h.who, a.hitWhen(h))":                     "结果行上的定位跳转",
	"ui_find_modal.go:findSegments ButtonBase label":                                                           "搜索范围分段标签靠选中样式提示",
	"ui_first_lang.go:firstScreenLanguage ButtonBase name":                                                     "语言分段标签靠选中样式提示",
	"internal/pages/github/page.go:githubPickRow AccentTextButton locales.GithubOpenGitHub()":                  "指向 GitHub 的外部链接",
	"internal/pages/highlights/page.go:alertRow ButtonBase item.Line":                                          "记录行的折叠标题带展开指示",
	"internal/pages/highlights/page.go:digestSection ButtonBase title":                                         "摘要条目的折叠标题带展开指示",
	"internal/pages/highlights/page.go:recordSection ButtonBase title + \" \" + item.Line":                     "旧记录的折叠标题带展开指示",
	"internal/pages/highlights/page.go:inTaskLink ButtonBase label":                                            "跳到所属任务的行内链接",
	"ui_highlights_frame.go:highlightsParts ButtonBase name":                                                   "分段导航以选中状态标识当前页",
	"ui_highlights_frame.go:achievementTabs ButtonBase names[page]":                                            "成果页签以选中状态标识当前页",
	"ui_highlights_frame.go:todosSection AccentTextButton locales.HighlightsAllTodos()":                        "跳到完整待办列表的链接",
	"ui_model_picker.go:pickerQuick ButtonBase title + \" · \" + row.name":                                     "浮层里的快捷模型选择项",
	"ui_model_picker.go:pickerModelLine ButtonBase tip + \" · \" + row.name":                                   "模型行尾的星标图标",
	"ui_model_picker.go:pickerTier ButtonBase label":                                                           "强度分段标签靠选中样式提示",
	"ui_nav.go:earlierTasks ButtonBase locales.NavEarlierTasks()":                                              "较早任务的折叠标题",
	"ui_nav.go:navRow ButtonBase":                                                                              "侧栏导航本身是整行入口，有选中样式",
	"ui_needs.go:needsGroup ButtonBase":                                                                        "待处理分组标题可展开",
	"ui_onboarding_free.go:guideFree AccentTextButton locales.OnboardingOtherAI()":                             "当前引导旁切换到其他 AI 的次要链接",
	"internal/pages/outputs/page.go:View AccentTextButton locales.OutputsShowAll()":                            "查看所有成果的链接",
	"internal/pages/outputs/page.go:View AccentTextButton locales.OutputsOpenTask()":                           "跳到来源任务的链接",
	"internal/pages/outputs/page.go:outputRow ButtonBase locales.OutputsPreview(output.Name)":                  "文件名所在整行是预览入口",
	"internal/pages/outputs/page.go:outputMenu ButtonBase label":                                               "成果行尾的图标菜单",
	"ui_pick_steps.go:menuItemMarked ButtonBase":                                                               "弹出选择列表中的选项，有选中标记",
	"ui_preview.go:previewModal QuietButton \"‹\"":                                                             "左箭头翻到上一张图",
	"ui_preview.go:previewModal QuietButton \"›\"":                                                             "右箭头翻到下一张图",
	"ui_preview.go:previewModal ButtonBase locales.PreviewZoom()":                                              "单击图片本身可切换缩放",
	"internal/pages/research/page.go:researchRow ButtonBase":                                                   "调研列表的整行导航入口",
	"internal/pages/todos/page.go:Row ButtonBase":                                                              "待办列表的整行导航入口",
	"internal/pages/projects/page.go:View ButtonBase":                                                          "项目列表的整行导航入口",
	"ui_sessions.go:sessionsGroup ButtonBase":                                                                  "会话分组的折叠标题",
	"ui_settings.go:settingsButton ButtonBase locales.SettingsTitle()":                                         "齿轮是设置入口",
	"ui_settings_nav.go:fullRecordLink ButtonBase locales.SettingsNavFullRecord()":                             "打开完整记录的导航链接",
	"internal/pages/appearance/page.go:appearanceMode ButtonBase m.Name":                                       "外观选项靠当前选中样式提示",
	"internal/pages/appearance/page.go:languageSetting ButtonBase name":                                        "语言选项靠当前选中样式提示",
	"ui_side.go:sidePane ButtonBase locales.SideWindowOpen()":                                                  "打开小窗的工具栏图标",
	"ui_side.go:sidePane ButtonBase":                                                                           "侧栏的工具栏次要操作",
	"ui_side_window.go:sideWindowTitleBar ButtonBase":                                                          "小窗标题栏的图标操作",
	"ui_side_zoom.go:sideZoomBar ButtonBase label":                                                             "缩放工具栏的加减图标",
	"ui_side_zoom.go:sideZoomBar ButtonBase locales.SideZoomReset()":                                           "缩放工具栏的恢复比例操作",
	"ui_task_background.go:taskBackgroundView ButtonBase label":                                                "后台工作摘要作为折叠标题",
	"ui_task_board.go:taskBoard ButtonBase locales.TaskBoardCollapse()":                                        "看板工具栏的折叠图标",
	"ui_task_board.go:boardDoneLane ButtonBase locales.TaskBoardGroupCount(len(in), boardGroupName(\"done\"))": "完成栏的展开标题",
	"ui_task_board.go:boardCard ButtonBase childLabel(child)":                                                  "点击看板卡片标题打开子任务",
	"ui_task_board.go:boardFoldLine ButtonBase locales.TaskBoardOpen()":                                        "折叠后的任务行可跳到任务",
	"ui_task_child_record.go:childOpenRow AccentTextButton locales.TaskChildRecord()":                          "查看子任务记录的行尾链接",
	"ui_task_child_record.go:childReport ButtonBase label":                                                     "子任务报告摘要作为折叠标题",
	"ui_task_header.go:taskHeaderFold ButtonBase label":                                                        "任务标题栏的折叠操作",
	"ui_task_lock.go:lockChip ButtonBase":                                                                      "锁定选择行样式在 InsetRing 外设置",
	"ui_task_menu.go:taskMenuButton ButtonBase label":                                                          "任务标题栏的省略号菜单",
	"ui_task_menu.go:taskActionRow ButtonBase action.label":                                                    "任务弹出菜单中的整行选项",
	"ui_task_orders.go:taskOrdersView ButtonBase summary":                                                      "派单摘要作为折叠标题",
	"ui_task_orders.go:taskOrdersView ButtonBase label":                                                        "派单历史作为折叠标题",
	"ui_task_plan.go:taskPlanChip ButtonBase label":                                                            "计划状态芯片在构造之后设置样式",
	"ui_task_plan.go:taskPlanView ButtonBase locales.TaskPlanFold()":                                           "任务计划的折叠标题",
	"ui_task_plan.go:planEarlierView ButtonBase label":                                                         "旧版计划的折叠标题",
	"ui_task_send.go:heyaNoteLine ButtonBase":                                                                   "从消息行尾跳到主聊天的链接",
	"ui_task_sort.go:taskSortButton ButtonBase locales.TaskSortSort()":                                         "列表工具栏的排序图标",
	"ui_task_usage.go:taskMetaLine ButtonBase":                                                                 "状态栏的用量数字可展开明细",
	"ui_team.go:teamMoreToggle AccentTextButton text":                                                          "展开或收起更多历史分工记录",
	"internal/ui/kit/settings.go:AgentMenuItemInk ButtonBase label":                                            "选择菜单中的整行选项",
	"internal/ui/kit/settings.go:SettingsMenuDanger ButtonBase label":                                          "弹出菜单中的危险操作项，用危险色标记",
	"internal/ui/kit/settings.go:SettingsSegment ButtonBase name":                                              "分段标签靠选中样式提示",
	"internal/pages/skills/detail.go:skillDetailModal QuietButton \"✕\"":                                       "关闭详情面板的叉号图标",
	"internal/pages/skills/detail.go:skillDetailModal AccentTextButton word":                                   "展开或收起技能详情中的长说明",
	"internal/pages/skills/skills.go:skillRow ButtonBase locales.SkillsDetailsLabel(item.name)":                "技能列表的名称区域用于打开详情",
	"internal/pages/skills/skills.go:skillsElsewhere ButtonBase label":                                         "其他来源列表的折叠标题",
}
