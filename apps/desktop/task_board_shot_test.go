package main

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"
)

// TestTaskBoardShots saves the subtasks board  for the owner to look
// at: HEYA_SHOT=<dir>. Off by default. The open board with a card waiting on
// the owner and a card whose background work runs, dark; the shut
// board with its header button and one line over the box; and the left
// column's parent row.
func TestTaskBoardShots(t *testing.T) {
	dir := os.Getenv("HEYA_SHOT")
	if dir == "" {
		t.Skip("HEYA_SHOT not set")
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	parent := heyaapi.Task{ID: 893, Title: "跨机派单", Status: "idle", Dir: "heya", CreatedAt: at(-30), ReportedAt: at(-5),
		DisplayState: "waiting", Column: "you", ColumnReason: "card",
		ChildNeeds:  []heyaapi.TaskChild{{ID: 909, Title: "上线验收", Reason: "card"}},
		ChildCounts: &heyaapi.TaskChildCounts{You: 1, Running: 1, Waiting: 1, Done: 1, Total: 4}}
	other := heyaapi.Task{ID: 901, Title: "整理周报", Status: "idle", Dir: "heya", CreatedAt: at(-40), ReportedAt: at(-12), DisplayState: "done"}
	// The row shot needs a listed parent without a card of its own (a task with
	// a card waits in Needs you as the card, not as its row).
	rowTask := heyaapi.Task{ID: 894, Title: "跨机派单（本周）", Status: "idle", Dir: "heya", CreatedAt: at(-35), ReportedAt: at(-6), DisplayState: "done",
		ChildCounts: &heyaapi.TaskChildCounts{You: 1, Running: 1, Waiting: 1, Done: 1, Total: 4}}
	detail := parent
	detail.Children = []heyaapi.TaskChild{
		{ID: 905, Title: "写测试", Column: "done", Reason: "done", Plan: &heyaapi.TaskChildPlan{Done: 3, Total: 3}},
		{ID: 909, Title: "上线验收", Column: "you", Reason: "card", Plan: &heyaapi.TaskChildPlan{Done: 4, Total: 6}, Machine: "example-mac-b", LastActionAt: at(-6)},
		{ID: 912, Title: "整理文档", Column: "running", Reason: "background", Plan: &heyaapi.TaskChildPlan{Done: 2, Total: 5},
			Step: "改 README 的安装一节", Machine: "example-mac-a", LastActionAt: at(-18),
			Background: []heyaapi.TaskBackground{{Kind: "agent", Label: "codex 复审", StartedAt: at(-3)}}},
		{ID: 915, Title: "对账脚本", Column: "waiting", Reason: "scheduled", Plan: &heyaapi.TaskChildPlan{Done: 1, Total: 4},
			Step: "等写测试的结果", Machine: "example-mac-a", LastActionAt: at(-32)},
	}
	timeline := []heyaapi.TaskTimelineEntry{
		{Kind: "heya", At: at(-33), Text: "把派单拆成四路：写测试、上线验收、整理文档、对账脚本，各自在跑，右边能看到每路做到哪。"},
		{Kind: "owner", At: at(-20), Text: "example-mac-b 那边换新版前先告诉我"},
		{Kind: "report", At: at(-5), Text: "写测试那一路做完了：新加的 12 个测试都过了。上线验收要在 example-mac-b 上清掉旧的构建目录，等你批一条命令。"},
	}
	child, parentID := int64(909), int64(893)
	card := heyaapi.PendingItem{Target: "approval", ID: "ap-child", Outlet: "app", CreatedAt: at(-2), ExpiresAt: at(30), EventID: 907,
		Approval: &heyaapi.Approval{ID: "ap-child", Tool: "Bash", Preview: "rm -rf build", ExpiresAt: at(30), Task: &child},
		Task:     &parentID, Child: &child}
	api := &testAPI{tasks: []heyaapi.Task{parent, other, rowTask}, task: heyaapi.TaskDetail{Task: detail, Timeline: timeline},
		pending: []heyaapi.PendingItem{card}, taskByID: map[int64]heyaapi.TaskDetail{
			909: {Task: heyaapi.Task{ID: 909, Title: "上线验收", Status: "idle", Parent: 893}, Timeline: []heyaapi.TaskTimelineEntry{
				{Kind: "owner", At: at(-20), Text: "换新版前先告诉我"},
				{Kind: "report", At: at(-6), Text: "在 example-mac-b 上换新版，旧的构建目录要清掉，等你批。"},
			}},
		}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.a.selectTask(893)
	h.a.state.OpenTask(context.Background(), 893)
	tt := ui.NewTester(h.a.mainView, 1280, 860)
	deadline := time.Now().Add(3 * time.Second)
	//: the board starts shut; the owner opens it from the header button.
	for tt.Frame(); !hasLabel(tt, "子任务 4 · 1 等你") && time.Now().Before(deadline); tt.Frame() {
		time.Sleep(20 * time.Millisecond)
	}
	mustClick(t, tt, "子任务 4 · 1 等你")
	for tt.Frame(); !(hasLabel(tt, "上线验收") && hasLabel(tt, "rm -rf build")) && time.Now().Before(deadline); tt.Frame() {
		time.Sleep(20 * time.Millisecond)
	}
	for _, label := range []string{"子任务 4", "上线验收", "后台在跑：codex 复审 · 3 分钟", "rm -rf build"} {
		mustLabel(t, tt, label)
	}
	saveShot(t, tt, filepath.Join(dir, "mac-board-open.png"))
	saveShot(t, tt, filepath.Join(dir, "mac-board-background.png"))
	tt.SetDark(true)
	tt.Frame()
	saveShot(t, tt, filepath.Join(dir, "mac-board-open-dark.png"))
	tt.SetDark(false)
	tt.Frame()
	mustClick(t, tt, "收起子任务看板")
	tt.Frame()
	for _, label := range []string{"子任务 4 · 1 等你", "打开子任务看板"} {
		mustLabel(t, tt, label)
	}
	saveShot(t, tt, filepath.Join(dir, "mac-board-closed.png"))
	h.a.selectNew()
	tt.Frame()
	mustLabel(t, tt, "子任务 1/4")
	saveShot(t, tt, filepath.Join(dir, "mac-board-rows.png"))
}

func TestTaskNeedsYouRowNamesFailedChild(t *testing.T) {
	parent := heyaapi.Task{ID: 893, Title: "跨机派单", Status: "running", DisplayState: "waiting",
		Column: "you", ColumnReason: "error",
		Activity: &heyaapi.TaskActivity{Kind: "you", Reason: "error", Why: "子任务 #909 出错了",
			Who: &heyaapi.TaskActivityWho{ID: 909, Title: "上线验收"}}}
	h := newTestApp(t, &testAPI{tasks: []heyaapi.Task{parent}}, true)
	h.waitReady(t)
	tt := ui.NewTester(h.a.mainView, 1280, 860)
	tt.Frame()
	mustLabel(t, tt, parent.Activity.Why)
	mustLabel(t, tt, parent.Activity.Who.Title)
	if hasLabel(tt, "出错") {
		t.Fatal("the running parent has a standalone error label")
	}
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		saveShot(t, tt, filepath.Join(dir, "mac-task-you-row.png"))
	}
}

func TestTaskOwnerItem(t *testing.T) {
	why := "请在手机上打开账户设置，进入设备管理，核对待授权设备名称、所在位置和发起时间，确认都与这一轮发出的请求一致后，再点本次授权。"
	task := heyaapi.Task{ID: 893, Title: "核对设备授权", Status: "idle", Column: "you", ColumnReason: "do",
		Activity: &heyaapi.TaskActivity{Kind: "you", Reason: "do", Why: why}}
	h := newTestApp(t, &testAPI{tasks: []heyaapi.Task{task}, task: heyaapi.TaskDetail{Task: task}}, true)
	h.waitReady(t)
	tt := ui.NewTester(h.a.mainView, 1024, 768)
	tt.Frame()
	mustLabel(t, tt, why)
	h.a.selectTask(task.ID)
	h.a.state.OpenTask(context.Background(), task.ID)
	tt.Frame()
	mustLabel(t, tt, "轮到你："+why)
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		saveShot(t, tt, filepath.Join(dir, "mac-task-owner-item.png"))
	}
}

// TestTaskNowActions also saves the three owner-action states when HEYA_SHOT is set.
func TestTaskNowActions(t *testing.T) {
	for _, scenario := range []struct {
		reason, why        string
		ids, labels, paths []string
	}{
		{"error", "出错了", []string{"retry", "close"}, []string{"重试", "关掉 #909"}, []string{"messages", "close"}},
		{"quiet-stuck", "卡住 45 分钟", []string{"progress", "interrupt", "close"}, []string{"问问进度", "打断", "关掉 #909"}, []string{"messages", "interrupt", "close"}},
		{"halfway", "没说清去向", []string{"close"}, []string{"关掉 #909"}, []string{"close"}},
	} {
		t.Run(scenario.reason, func(t *testing.T) {
			child := heyaapi.TaskChild{ID: 909, Title: "上线验收", Column: "you", Reason: scenario.reason}
			reason := "子任务 #909 " + scenario.why
			activity := &heyaapi.TaskActivity{Kind: "you", Reason: scenario.reason,
				Who: &heyaapi.TaskActivityWho{ID: child.ID, Title: child.Title}, Why: reason}
			now := testNow
			if scenario.reason == "quiet-stuck" {
				activity.Kind, activity.Stuck, activity.Minutes = "quiet", true, 45
				activity.Since = now.Add(-45 * time.Minute).UnixMilli()
				if got := taskNowText(heyaapi.Task{ID: 893, Activity: activity}, now.Add(time.Minute)); got != "轮到你：子任务 #909 卡住 46 分钟" {
					t.Fatalf("elapsed text did not advance: %q", got)
				}
			}
			for i, id := range scenario.ids {
				action := heyaapi.TaskActivityAction{ID: id, Label: scenario.labels[i], Method: "POST", Path: "/api/tasks/909/" + scenario.paths[i]}
				if scenario.paths[i] == "messages" {
					action.Body = &struct {
						Text string `json:"text"`
					}{Text: scenario.labels[i]}
				}
				activity.Actions = append(activity.Actions, action)
			}
			parent := heyaapi.Task{ID: 893, Title: "跨机派单", Status: "idle", Column: "you", Activity: activity,
				Children: []heyaapi.TaskChild{child}, ChildNeeds: []heyaapi.TaskChild{child}, ChildCounts: &heyaapi.TaskChildCounts{You: 1, Total: 1}}
			api := &testAPI{tasks: []heyaapi.Task{parent}, task: heyaapi.TaskDetail{Task: parent}}
			api.onCloseTask = func(id int64) {
				if id != child.ID {
					return
				}
				parent.Activity, parent.ChildNeeds = &heyaapi.TaskActivity{Kind: "done"}, nil
				parent.Column = "done"
				parent.Children = []heyaapi.TaskChild{{ID: child.ID, Title: child.Title, Column: "closed", Reason: "closed"}}
				parent.ChildCounts = &heyaapi.TaskChildCounts{Done: 1, Total: 1}
				api.tasks, api.task.Task = []heyaapi.Task{parent}, parent
			}
			h := newTestApp(t, api, true)
			h.waitReady(t)
			h.a.selectTask(parent.ID)
			h.a.state.OpenTask(context.Background(), parent.ID)
			tt := ui.NewTester(h.a.mainView, 1280, 860)
			tt.Frame()
			status := "轮到你：" + reason
			mustLabel(t, tt, status)
			for _, label := range scenario.labels {
				mustLabel(t, tt, label)
			}
			if dir := os.Getenv("HEYA_SHOT"); dir != "" {
				if err := os.MkdirAll(dir, 0o755); err != nil {
					t.Fatal(err)
				}
				saveShot(t, tt, filepath.Join(dir, "mac-task-you-"+scenario.reason+".png"))
			}
			const closeButton = "关掉 #909"
			confirm := false
			h.a.confirm = func(title, message, detail, yes string) bool {
				accepted := false
				h.a.showQuestion(kit.Question{Title: title, Message: message, Detail: detail, Yes: yes,
					ReturnYes: true, Answer: func(value bool) { accepted = value }})
				dialog := ui.NewTester(h.a.mainView, 1280, 860)
				dialog.Frame()
				mustLabel(t, dialog, "关闭「#909 上线验收」？")
				mustLabel(t, dialog, "正在做的活会停下，下面还开着的子任务也会一起关闭。之后仍可在「已关闭」里查看。")
				if confirm {
					mustClick(t, dialog, "关闭")
				} else {
					if dir := os.Getenv("HEYA_SHOT"); dir != "" && scenario.reason == "error" {
						saveShot(t, dialog, filepath.Join(dir, "mac-task-you-close-confirm.png"))
					}
					mustClick(t, dialog, "取消")
				}
				return accepted
			}
			mustClick(t, tt, closeButton)
			api.mu.Lock()
			closedBeforeConfirm := len(api.closedTasks)
			api.mu.Unlock()
			if closedBeforeConfirm != 0 {
				t.Fatal("cancel closed a task")
			}
			confirm = true
			tt.Frame()
			mustClick(t, tt, closeButton)
			deadline := time.Now().Add(3 * time.Second)
			for tt.Frame(); hasLabel(tt, closeButton) && time.Now().Before(deadline); tt.Frame() {
				time.Sleep(20 * time.Millisecond)
			}
			api.mu.Lock()
			sent := len(api.closedTasks) == 1 && api.closedTasks[0] == child.ID
			api.mu.Unlock()
			if !sent || hasLabel(tt, status) || hasLabel(tt, closeButton) {
				t.Fatalf("close did not refresh the parent after targeting child #909: sent=%t", sent)
			}
		})
	}
}

func TestTaskNowOpensGrandchildRecord(t *testing.T) {
	const parentID, childID = 893, 909
	child := heyaapi.TaskChild{ID: childID, Title: "上线验收", Column: "you", Reason: "decide"}
	parent := heyaapi.Task{ID: parentID, Title: "跨机派单", Status: "idle", Column: "you",
		ChildNeeds: []heyaapi.TaskChild{child}, Children: []heyaapi.TaskChild{{ID: 900, Title: "中间任务"}},
		Activity: &heyaapi.TaskActivity{Kind: "you", Reason: child.Reason, Why: "子任务 #909 要你定",
			Who:     &heyaapi.TaskActivityWho{ID: child.ID, Title: child.Title},
			Actions: []heyaapi.TaskActivityAction{{ID: "look", Method: "open", Path: "/api/tasks/909"}}}}
	api := &testAPI{tasks: []heyaapi.Task{parent}, task: heyaapi.TaskDetail{Task: parent},
		taskByID: map[int64]heyaapi.TaskDetail{childID: {
			Task:     heyaapi.Task{ID: childID, Parent: 900, Title: child.Title, Status: "idle"},
			Timeline: []heyaapi.TaskTimelineEntry{{Kind: "report", Text: "要你定：选哪个版本", At: at(-1)}},
		}}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.a.selectTask(parentID)
	h.a.state.OpenTask(context.Background(), parentID)
	tt := ui.NewTester(h.a.mainView, 1280, 860)
	tt.Frame()
	mustClick(t, tt, "看看")
	title := "子任务「#909 上线验收」的全部记录"
	deadline := time.Now().Add(3 * time.Second)
	for tt.Frame(); !hasLabel(tt, title) && time.Now().Before(deadline); tt.Frame() {
		time.Sleep(20 * time.Millisecond)
	}
	mustLabel(t, tt, title)
	if h.a.child.full != childID || h.a.selectedTask() != parentID {
		t.Fatal("the grandchild record should open over the parent task")
	}
}

func TestTaskUndeliveredActions(t *testing.T) {
	for _, remote := range []bool{false, true} {
		name, why, id := "local", "消息 45 分钟没送出去", "123"
		method, retry, drop := "DELETE", "/api/queue/123/now", "/api/queue/123"
		if remote {
			name, why, id = "remote", why+"（发往另一台 Mac）", "abcdefghijklmno1"
			method, retry, drop = "POST", "/api/outbox/resolve", "/api/outbox/resolve"
		}
		t.Run(name, func(t *testing.T) {
			task := heyaapi.Task{ID: 909, Title: "上线验收", Status: "idle", Column: "you", ColumnReason: "undelivered",
				Activity: &heyaapi.TaskActivity{Kind: "you", Reason: "undelivered", Why: why,
					Who: &heyaapi.TaskActivityWho{ID: 909, Title: "上线验收"},
					Actions: []heyaapi.TaskActivityAction{
						{ID: "resend", Label: "重发", Method: "POST", MessageID: id, Path: retry},
						{ID: "withdraw", Label: "撤回这条", Method: method, MessageID: id, Path: drop},
						{ID: "close", Method: "POST", Path: "/api/tasks/909/close"},
					}}}
			api := &testAPI{tasks: []heyaapi.Task{task}, task: heyaapi.TaskDetail{Task: task}, withdrawn: heyaapi.Withdrawn{Text: "带回的原文"}}
			h := newTestApp(t, api, true)
			h.waitReady(t)
			h.a.selectTask(task.ID)
			h.a.state.OpenTask(context.Background(), task.ID)
			tt := ui.NewTester(h.a.mainView, 1280, 860)
			tt.Frame()
			for _, label := range []string{"轮到你：" + why, "重发", "撤回这条", "关掉 #909"} {
				mustLabel(t, tt, label)
			}
			if dir := os.Getenv("HEYA_SHOT"); dir != "" {
				saveShot(t, tt, filepath.Join(dir, "undelivered-"+name+".png"))
			}
			if !remote {
				mustClick(t, tt, "撤回这条")
				h.waitUntil(t, "withdrawn text in task draft", func(appstate.Snapshot) bool {
					draft := h.a.taskDrafts[task.ID]
					return draft != nil && *draft == "带回的原文"
				})
			}
		})
	}
}

func TestTaskForwardedWithdrawalNotice(t *testing.T) {
	const id = "abcdefghijklmno1"
	const why = "消息 45 分钟没送出去（发往另一台 Mac）。消息正在发送，或还有后续消息依赖它，暂时无法撤回。"
	resend := heyaapi.TaskActivityAction{ID: "resend", Label: "重发", Method: "POST", Path: "/api/outbox/resolve", MessageID: id}
	withdraw := heyaapi.TaskActivityAction{ID: "withdraw", Label: "撤回这条", Method: "POST", Path: "/api/outbox/resolve", MessageID: id}
	for _, code := range []string{"", "dependent", "sent"} {
		t.Run(code, func(t *testing.T) {
			actions := []heyaapi.TaskActivityAction{resend}
			reason := why
			if code != "" {
				actions = append(actions, withdraw)
				reason = "消息 45 分钟没送出去（发往另一台 Mac）"
			}
			actions = append(actions, heyaapi.TaskActivityAction{ID: "close", Method: "POST", Path: "/api/tasks/909/close"})
			task := heyaapi.Task{ID: 909, Title: "上线验收", Status: "idle", Column: "you", ColumnReason: "undelivered",
				Activity: &heyaapi.TaskActivity{Kind: "you", Reason: "undelivered", Why: reason,
					Who: &heyaapi.TaskActivityWho{ID: 909, Title: "上线验收"}, Actions: actions}}
			api := &testAPI{tasks: []heyaapi.Task{task}, task: heyaapi.TaskDetail{Task: task}}
			h := newTestApp(t, api, true)
			h.waitReady(t)
			h.a.selectTask(task.ID)
			h.a.state.OpenTask(context.Background(), task.ID)
			tt := ui.NewTester(h.a.mainView, 1280, 860)
			tt.Frame()
			mustLabel(t, tt, "轮到你："+reason)
			name := "unavailable"
			if code != "" {
				api.mu.Lock()
				api.withdrawEr = &heyaapi.Error{Status: 409, Code: code}
				api.mu.Unlock()
				mustClick(t, tt, "撤回这条")
				want := locales.QueueWithdrawDependent()
				if code == "sent" {
					want = locales.ActionAlreadySent()
				}
				h.waitUntil(t, "remote error in task editor", func(appstate.Snapshot) bool {
					return h.a.queueNotes[h.a.taskDrafts[task.ID]] == want
				})
				tt.Frame()
				mustLabel(t, tt, want)
				if h.a.queueNotes[&h.a.chatDraft] != "" {
					t.Fatal("task error appeared in main chat")
				}
				name = code
			} else if _, ok := tt.AccessByRole(ui.RoleButton, "撤回这条"); ok {
				t.Fatal("a blocked withdrawal should have no button")
			}
			if dir := os.Getenv("HEYA_SHOT"); dir != "" {
				saveShot(t, tt, filepath.Join(dir, "undelivered-"+name+".png"))
			}
		})
	}
}

func TestNeedsYouEvidence(t *testing.T) {
	dir := os.Getenv("HEYA_SHOT")
	if dir == "" {
		t.Skip("HEYA_SHOT not set")
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	for _, scenario := range []struct {
		name, why string
		actions   []heyaapi.TaskActivityAction
	}{
		{"do", "请核对上线记录", []heyaapi.TaskActivityAction{{ID: "done-item", Label: "我做好了", Method: "POST", Path: "/api/tasks/893/messages", Body: &struct {
			Text string `json:"text"`
		}{Text: "做好了"}}}},
		{"decide", "请决定是否继续上线", []heyaapi.TaskActivityAction{{ID: "reply-item", Label: "回复", Method: "client", Path: "/api/tasks/893", MessageID: "report:task-report-demo"}}},
		{"safeguard", "操作被安全审查拦下", []heyaapi.TaskActivityAction{
			{ID: "close", Label: "关掉 #893", Method: "POST", Path: "/api/tasks/893/close"},
			{ID: "new-task", Label: "开新任务换个做法", Method: "client", Path: "/api/tasks/893"},
		}},
		{"auth", "要去测试电脑登录", []heyaapi.TaskActivityAction{
			{ID: "copy-login", Label: "复制登录命令", Method: "client", Path: "/api/tasks/893"},
			{ID: "terminal", Label: "打开终端", Method: "client", Path: "/api/tasks/893"},
			{ID: "signed-in", Label: "登好了继续", Method: "POST", Path: "/api/tasks/893/messages", Body: &struct {
				Text string `json:"text"`
			}{Text: "继续"}},
		}},
		{"blocked", "任务卡在终端弹窗，等你处理", []heyaapi.TaskActivityAction{
			{ID: "terminal", Label: "打开终端", Method: "client", Path: "/api/tasks/893"},
		}},
	} {
		t.Run(scenario.name, func(t *testing.T) {
			task := heyaapi.Task{ID: 893, Title: "上线验收", Status: "idle", Column: "you", Activity: &heyaapi.TaskActivity{
				Kind: "you", Why: scenario.why, Who: &heyaapi.TaskActivityWho{ID: 893, Title: "上线验收"}, Actions: scenario.actions,
			}}
			h := newTestApp(t, &testAPI{tasks: []heyaapi.Task{task}, task: heyaapi.TaskDetail{Task: task}}, true)
			h.waitReady(t)
			h.a.selectTask(task.ID)
			h.a.state.OpenTask(context.Background(), task.ID)
			tt := ui.NewTester(h.a.mainView, 1120, 780)
			tt.Frame()
			mustLabel(t, tt, "轮到你："+scenario.why)
			for _, action := range scenario.actions {
				mustLabel(t, tt, action.Label)
			}
			saveShot(t, tt, filepath.Join(dir, "needs-you-task-"+scenario.name+".png"))
		})
	}
}

func TestNeedsYouAlertEvidence(t *testing.T) {
	dir := os.Getenv("HEYA_SHOT")
	if dir == "" {
		t.Skip("HEYA_SHOT not set")
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	data := heyaapi.Highlights{Pending: heyaapi.HighlightsPending{
		Live:   []heyaapi.Alert{{Key: "claude-auth", Level: "error", Title: "Claude 登录失效", Fix: "在测试电脑的终端重新登录", Actions: []string{"copy-login", "recheck-claude"}}},
		Alerts: []heyaapi.HighlightItem{{EventID: 1, Task: 893, Actions: []string{"open-task"}, Line: "任务会话启动后没有收到挂钩事件"}},
	}}
	h := newTestApp(t, &testAPI{highlights: testHighlights{data: data}}, true)
	h.waitReady(t)
	tt := h.openHighlights(t)
	for _, label := range []string{"复制登录命令", "重新检测", "在任务 #893"} {
		mustLabel(t, tt, label)
	}
	saveShot(t, tt, filepath.Join(dir, "needs-you-highlights.png"))
}

func TestNeedsYouNotificationTextEvidence(t *testing.T) {
	dir := os.Getenv("HEYA_SHOT")
	if dir == "" {
		t.Skip("HEYA_SHOT not set")
	}
	task := heyaapi.Task{Title: "上线验收", Activity: &heyaapi.TaskActivity{Why: "要去测试电脑登录"}}
	title, body := taskNotificationText(task)
	tt := ui.NewTester(func(c *ui.Context) {
		p := kit.Colors(c.Theme().Dark)
		ui.Column(c).FillWidth().Padding(16).Gap(6).Children(func() {
			ui.Text(c, title).FontSize(kit.FontBody).Bold().TextColor(p.InkStrong)
			ui.Text(c, body).FontSize(kit.FontBody).TextColor(p.Ink)
		})
	}, 420, 110)
	tt.Frame()
	mustLabel(t, tt, task.Title)
	mustLabel(t, tt, task.Activity.Why)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	saveShot(t, tt, filepath.Join(dir, "needs-you-notification-text.png"))
}
