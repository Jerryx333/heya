package main

import (
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"
)

func TestTaskIslandProgress(t *testing.T) {
	for _, test := range []struct {
		name  string
		plan  *heyaapi.TaskPlan
		want  float32
		known bool
	}{
		{"no plan", nil, 0, false},
		{"empty plan", &heyaapi.TaskPlan{}, 0, false},
		{"started", &heyaapi.TaskPlan{Total: 4}, 0, true},
		{"half done", &heyaapi.TaskPlan{Done: 2, Total: 4}, .5, true},
		{"all done", &heyaapi.TaskPlan{Done: 4, Total: 4}, 1, true},
		{"inconsistent count", &heyaapi.TaskPlan{Done: 5, Total: 4}, 1, true},
	} {
		t.Run(test.name, func(t *testing.T) {
			got, known := islandProgress(test.plan)
			if got != test.want || known != test.known {
				t.Fatalf("progress = %v, %v; want %v, %v", got, known, test.want, test.known)
			}
		})
	}
}

func TestTaskIslandLifecycle(t *testing.T) {
	now := time.Now()
	tasks := []heyaapi.Task{
		{ID: 1, Column: "running", Status: "idle"},
		{ID: 2, Status: "running"},
		{ID: 3, Column: "waiting", Status: "running"},
		{ID: 4, Column: "done", Status: "idle"},
		{ID: 5, Column: "running", Status: "running"},
	}
	running, _ := splitRunning(tasks)
	recent, newest := updateTaskIsland(nil, running, tasks, nil, now)
	entries := taskIslandEntries(recent, running)
	if newest != 0 || len(entries) != 3 || entries[0].task.ID != 1 || entries[1].task.ID != 2 || entries[2].task.ID != 5 {
		t.Fatalf("initial island = %+v, newest %d", entries, newest)
	}

	tasks[0].Column = "done"
	tasks[1].Status, tasks[1].Decide, tasks[1].Advice = "idle", true, true
	tasks[4].Column = "waiting"
	recent, newest = updateTaskIsland(running, nil, tasks, recent, now)
	if len(recent) != 2 || newest != 1 || recent[0].task.ID != 1 || recent[0].kind != islandDone ||
		recent[1].task.ID != 2 || recent[1].kind != islandNeedsYou {
		t.Fatalf("running to done/needs you = %+v, newest %d", recent, newest)
	}
	kept, newest := updateTaskIsland(nil, nil, tasks, recent, now.Add(taskIslandRetention-time.Second))
	if len(kept) != 2 || newest != 0 {
		t.Fatalf("before expiry = %+v, newest %d", kept, newest)
	}
	if kept, _ = updateTaskIsland(nil, nil, tasks, recent, now.Add(taskIslandRetention)); len(kept) != 0 {
		t.Fatalf("at expiry = %+v", kept)
	}
	if left := forgetTaskIslandEntry(recent, 1); len(left) != 1 || left[0].task.ID != 2 || recent[0].task.ID != 1 {
		t.Fatalf("forget changed the wrong entries: %+v", left)
	}
	if len(taskIslandEntries(nil, nil)) != 0 {
		t.Fatal("empty island has entries")
	}
}

func TestTaskIslandNeeds(t *testing.T) {
	a := &App{}
	now := time.Now()
	card := appstate.Card{EventID: 21, Target: "approval", ID: "approval-1"}
	session := heyaapi.OwnerSession{ID: "waiting", State: "waiting"}
	ask := heyaapi.Task{ID: 1, Column: "you", Status: "idle", Advice: true}
	report := heyaapi.Task{ID: 2, Column: "done", Status: "idle"}
	s := appstate.Snapshot{TaskUnread: map[int64]bool{report.ID: true}}
	island := &a.taskIsland
	observe := func(at time.Time, running ...heyaapi.Task) {
		island.observe(s, running, a.askOrder(s), at)
	}
	observe(now)
	s.Pending, s.PendingReady = []appstate.Card{card}, true
	observe(now)
	s.OwnerSessions, s.SessionsLoaded = []heyaapi.OwnerSession{session}, true
	observe(now)
	s.Tasks = []heyaapi.Task{ask, report}
	observe(now)
	want := []string{cardSel(card), waitingSessionSel(session.ID), reportSel(ask.ID)}
	rows := island.rows()
	var ids []string
	for _, row := range rows {
		ids = append(ids, row.navID)
	}
	if island.expanded || !slices.Equal(ids, want) {
		t.Fatalf("startup: expanded=%v, rows=%v, want=%v", island.expanded, ids, want)
	}
	if rows[0].card == nil || rows[1].session == nil || rows[2].task.ID != ask.ID {
		t.Fatalf("wrong row payloads: %+v", rows)
	}
	for i, row := range rows {
		id, nav := row.destination()
		if i < 2 && (id != 0 || nav != want[i]) || i == 2 && (id != ask.ID || nav != "") {
			t.Errorf("row %d destination = %d, %q", i, id, nav)
		}
	}
	if rows[0].offersAdvice() || rows[1].offersAdvice() || !rows[2].offersAdvice() {
		t.Fatal("only the idle task with advice should offer it")
	}
	without := rows[2]
	without.task.Advice = false
	busy := rows[2]
	busy.task.Status = "running"
	if without.offersAdvice() || busy.offersAdvice() {
		t.Fatal("offered advice without Advice or while busy")
	}

	observe(now.Add(2 * taskIslandRetention))
	if len(island.rows()) != 3 || island.expanded {
		t.Fatal("startup needs expired or reopened")
	}
	s.Pending, s.OwnerSessions = nil, nil
	running := ask
	running.Status, running.Column = "running", "running"
	s.Tasks = []heyaapi.Task{running, report}
	observe(now, running)
	if len(island.rows()) != 1 || island.rows()[0].needsYou() {
		t.Fatal("handled needs remain")
	}
	s.Tasks = []heyaapi.Task{ask, report}
	observe(now)
	rows = island.rows()
	//: a new need shows collapsed.
	if len(rows) != 1 || rows[0].navID != reportSel(ask.ID) || island.expanded || len(island.recent) != 1 {
		t.Fatalf("new need should replace its recent row and stay collapsed: %+v", rows)
	}
	s.Tasks = []heyaapi.Task{{ID: ask.ID, Column: "done", Status: "idle"}, report}
	observe(now.Add(4 * time.Second))
	if len(island.rows()) != 0 || island.expanded {
		t.Fatal("handled need lingered as a recent row")
	}
}

func TestTaskIslandShots(t *testing.T) {
	dir := os.Getenv("HEYA_SHOT")
	for _, theme := range []string{"light", "dark"} {
		t.Run(theme, func(t *testing.T) {
			shotTaskIsland(t, dir, theme)
		})
	}
}

func shotTaskIsland(t *testing.T, dir, theme string) {
	cardOwner := heyaapi.Task{ID: 1380, Title: "对比朋友版和我的差异", Status: "idle", Column: "you",
		Activity: &heyaapi.TaskActivity{Kind: "you", Why: "1 张卡等你批"}}
	ask := heyaapi.Task{ID: 1385, Title: "英语课程包同步", Status: "idle", Column: "you", ColumnReason: "decide", Advice: true,
		Plan: &heyaapi.TaskPlan{Done: 2, Total: 3, Steps: []heyaapi.PlanStep{
			{Text: "拉取课程", Done: true}, {Text: "比较改动", Done: true}, {Text: "合并课程"},
		}}}
	one := heyaapi.Task{ID: 1392, Title: "Heya 屏幕任务进度岛", Status: "running", Column: "running", CreatedAt: at(-5),
		Step: &heyaapi.TaskStep{Summary: "正在接入待办卡片", At: at(-1)},
		Plan: &heyaapi.TaskPlan{Done: 2, Total: 4, Steps: []heyaapi.PlanStep{{Text: "其他任务的步骤"}}}}
	two := heyaapi.Task{ID: 1388, Title: "查 12 月雅加达飞上海机票", Status: "running", Column: "running", CreatedAt: at(-6),
		Step: &heyaapi.TaskStep{Summary: "正在对比携程和飞猪", At: at(-2)}, Plan: &heyaapi.TaskPlan{Done: 1, Total: 5}}
	done := heyaapi.Task{ID: 1383, Title: "整理会议纪要", Status: "running", Column: "running"}
	pending := approvalItem()
	pending.Task, pending.Approval.Task = &cardOwner.ID, &cardOwner.ID
	pending.Approval.Summary = "程序里删除文件"
	api := &testAPI{pending: []heyaapi.PendingItem{pending}, tasks: []heyaapi.Task{cardOwner, ask}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	oldTheme := kit.ActiveTheme()
	kit.SetActiveTheme(0)
	t.Cleanup(func() { kit.SetActiveTheme(oldTheme) })

	island := &h.a.taskIsland
	island.display = mygo.Display{Bounds: mygo.Rectangle{Width: 1440, Height: 900}}
	var bounds mygo.Rectangle
	tt := ui.NewTester(func(c *ui.Context) {
		snapshot := h.a.state.Snapshot()
		running, _ := splitRunning(snapshot.Tasks)
		island.observe(snapshot, running, h.a.askOrder(snapshot), c.Now())
		bounds = h.a.notchIslandView(c)
	}, islandCompact+2*notchEdge, 32+notchEdge)
	tt.SetDark(theme == "dark")
	resize := func() {
		tt.Advance(islandMotion.Duration)
		if bounds.Width > 0 {
			win := notchWindowBounds(bounds)
			tt.SetSize(win.Width, win.Height)
		}
		tt.Frame()
	}
	setTasks := func(tasks ...heyaapi.Task) {
		api.mu.Lock()
		api.tasks = append([]heyaapi.Task{cardOwner, ask}, tasks...)
		api.mu.Unlock()
		h.a.state.RefreshTasks(t.Context())
		tt.Frame()
		resize()
	}
	shot := func(scene string) {
		t.Helper()
		if dir == "" {
			return
		}
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatal(err)
		}
		saveShot(t, tt, filepath.Join(dir, scene+"-"+theme+".png"))
	}
	compact, expanded := locales.TaskIslandOpenPanel(), locales.TaskIslandClosePanel()
	tt.Frame()
	mustLabel(t, tt, compact)
	mustLabel(t, tt, locales.TaskIslandNeedsCount(2))
	shot("1392-needs-only-compact")

	tt.Move(30, 15)
	tt.Frame()
	tt.Advance(90 * time.Millisecond)
	if bounds.Width <= islandCompact || bounds.Width >= islandHover {
		t.Fatalf("hover width did not animate: %+v", bounds)
	}
	tt.Move(-1, -1)
	tt.Frame()
	resize()

	setTasks(one, two, done)
	mustLabel(t, tt, compact)
	shot("1392-needs-and-running-compact")
	done.Status, done.Column, done.Gist = "idle", "done", "纪要已经整理好"
	setTasks(one, two, done)
	//: a task that just finished stays collapsed, with the dot.
	resize()
	mustLabel(t, tt, compact)
	mustLabel(t, tt, locales.TaskIslandUnread())
	mustClick(t, tt, compact)
	resize()
	mustLabel(t, tt, expanded)
	mustLabel(t, tt, pending.Approval.Summary)
	mustLabel(t, tt, ask.Title)
	doneLabel := locales.TaskIslandTitleLine(taskNumber(done.ID), done.Title)
	oneLabel := locales.TaskIslandTitleLine(taskNumber(one.ID), one.Title)
	mustLabel(t, tt, doneLabel)
	mustLabel(t, tt, oneLabel)
	mustLabel(t, tt, locales.TaskIslandTitleLine(taskNumber(two.ID), two.Title))
	mustLabel(t, tt, adviceButton())
	mustLabel(t, tt, "合并课程")
	if slices.Contains(tt.Texts(), "其他任务的步骤") {
		t.Fatal("step strip appeared for a later task")
	}
	shot("1392-needs-expanded")

	mustClick(t, tt, adviceButton())
	h.waitUntil(t, "岛上按建议发送", func(appstate.Snapshot) bool {
		api.mu.Lock()
		defer api.mu.Unlock()
		return len(api.sendCalls) == 1 && strings.HasPrefix(api.sendCalls[0].ID, "task-1385:") &&
			api.sendCalls[0].Text == suggestReply()
	})
	resize()
	if hasLabel(tt, adviceButton()) || !island.expanded || h.a.selectedTask() == ask.ID {
		t.Fatal("sent advice remained available, collapsed the island, or navigated")
	}
	mustClick(t, tt, locales.TaskIslandAcknowledge())
	if hasLabel(tt, doneLabel) {
		t.Fatal("acknowledged task stayed visible")
	}
	mustClick(t, tt, pending.Approval.Summary)
	card := h.a.state.Snapshot().Pending[0]
	if island.expanded || h.a.navCurrent() != cardSel(card) {
		t.Fatalf("card click did not choose its sidebar row: %q", h.a.navCurrent())
	}
	resize()
	mustClick(t, tt, compact)
	resize()
	mustClick(t, tt, ask.Title)
	if island.expanded || h.a.selectedTask() != ask.ID {
		t.Fatal("needs-you task click did not open its detail")
	}
	resize()
	mustClick(t, tt, compact)
	resize()
	mustClick(t, tt, oneLabel)
	if island.expanded || h.a.selectedTask() != one.ID {
		t.Fatal("running task click did not open its detail")
	}
}

func islandApprovalItems() (heyaapi.PendingItem, heyaapi.PendingItem) {
	first, second := approvalItem(), approvalItem()
	first.Approval.Label = "程序里删除文件"
	first.Approval.Summary = "在 main 测试和本单测试上都跑一遍"
	first.Approval.Why = "模型复核：高风险；删除范围是旧的构建产物"
	detail := "要删除：build、dist"
	first.Approval.Detail = &detail
	second.ID, second.Approval.ID, second.EventID = "approval-2", "approval-2", 22
	second.Approval.Label = "清理缓存"
	second.Approval.Summary = "删除可重新生成的测试缓存"
	second.Approval.Why = "模型复核：低风险；仅影响本机缓存"
	detail2 := "要删除：测试缓存目录"
	second.Approval.Detail = &detail2
	return first, second
}

func TestTaskIslandApprovalActions(t *testing.T) {
	t.Run("审批与拒绝确认", func(t *testing.T) {
		first, second := islandApprovalItems()
		api := &testAPI{pending: []heyaapi.PendingItem{first, second}}
		h := newTestApp(t, api, true)
		h.waitReady(t)
		s := &h.a.taskIsland
		s.display = mygo.Display{Bounds: mygo.Rectangle{Width: 1440, Height: 1400}}
		s.expanded = true
		tt := ui.NewTester(func(c *ui.Context) {
			snapshot := h.a.state.Snapshot()
			s.observe(snapshot, nil, h.a.askOrder(snapshot), c.Now())
			h.a.notchIslandView(c)
		}, islandExpanded, 700)
		tt.SetPreferences(ui.Preferences{ReduceMotion: true})
		tt.Frame()
		tt.Advance(time.Millisecond)
		mustLabel(t, tt, first.Approval.Label)
		mustLabel(t, tt, second.Approval.Label)
		if count := strings.Count(strings.Join(tt.Texts(), "\n"), locales.CardsApprove()); count != 2 {
			t.Fatalf("批准按钮数 = %d，预期 2", count)
		}
		var queued []func()
		h.a.dispatch = func(fn func()) { queued = append(queued, fn) }
		mustClick(t, tt, locales.CardsApprove())
		tt.Frame()
		_ = tt.Click(locales.CardsApprove())
		_ = tt.Click(locales.CardsReject())
		if len(queued) != 1 || hasLabel(tt, locales.CardsRejectWithReason()) || !s.expanded || h.a.navCurrent() == cardSel(s.snapshot.Pending[0]) {
			t.Fatalf("提交没有防重复、拒绝仍可用或发生跳转，排队数 = %d", len(queued))
		}
		queued[0]()
		tt.Frame()
		api.mu.Lock()
		approved := append([]string(nil), api.approveIDs...)
		api.mu.Unlock()
		if !slices.Equal(approved, []string{first.ID}) || hasLabel(tt, first.Approval.Label) {
			t.Fatalf("批准结果 = %v，已批卡片应消失", approved)
		}
		mustClick(t, tt, locales.CardsReject())
		tt.Advance(time.Millisecond)
		if len(queued) != 1 {
			t.Fatal("打开理由框就提交了拒绝")
		}
		mustClick(t, tt, locales.CardsReasonHint())
		tt.Type("稍后处理")
		mustClick(t, tt, locales.CardsRejectWithReason())
		if len(queued) != 2 {
			t.Fatalf("确认拒绝后排队数 = %d", len(queued))
		}
		queued[1]()
		tt.Frame()
		api.mu.Lock()
		rejected := append([]messageCall(nil), api.rejectCalls...)
		api.mu.Unlock()
		if len(rejected) != 1 || rejected[0].ID != second.ID || rejected[0].Text != "稍后处理" || len(s.rows()) != 0 {
			t.Fatalf("拒绝结果 = %+v，剩余行 = %d", rejected, len(s.rows()))
		}
	})
	t.Run("问题卡无审批按钮", func(t *testing.T) {
		a := &App{now: time.Now}
		card := appstate.Card{PendingItem: questionItem(false)}
		s := &a.taskIsland
		s.display = mygo.Display{Bounds: mygo.Rectangle{Width: 1280, Height: 800}}
		s.observe(appstate.Snapshot{Pending: []appstate.Card{card}}, nil, []string{cardSel(card)}, time.Now())
		s.expanded = true
		tt := ui.NewTester(func(c *ui.Context) { a.notchIslandView(c) }, islandExpanded, 200)
		mustLabel(t, tt, cardKindTitle(card))
		if hasLabel(tt, locales.CardsApprove()) || hasLabel(tt, locales.CardsReject()) {
			t.Fatal("问题卡显示了审批按钮")
		}
	})
}

func TestTaskIslandApprovalShots(t *testing.T) {
	for _, theme := range []string{"light", "dark"} {
		t.Run(theme, func(t *testing.T) {
			now := time.Date(2026, time.November, 26, 0, 30, 0, 0, time.Local)
			a := &App{now: func() time.Time { return now }}
			s := &a.taskIsland
			first, second := islandApprovalItems()
			first.ExpiresAt = now.Add(3 * time.Minute).UnixMilli()
			second.ExpiresAt = now.Add(5 * time.Minute).UnixMilli()
			snapshot := appstate.Snapshot{
				Pending: []appstate.Card{{PendingItem: first}, {PendingItem: second}},
				Tasks:   []heyaapi.Task{{ID: 1, Title: "请定上线时间", Status: "idle", Column: "you"}},
			}
			running := []heyaapi.Task{
				{ID: 2, Title: "跑构建测试", Status: "running", Column: "running"},
				{ID: 3, Title: "整理发布说明", Status: "running", Column: "running"},
			}
			s.display = mygo.Display{Bounds: mygo.Rectangle{Width: 1440, Height: 1280}}
			s.observe(snapshot, running, a.askOrder(snapshot), time.Now())
			var bounds mygo.Rectangle
			tt := ui.NewTester(func(c *ui.Context) { bounds = a.notchIslandView(c) }, islandExpanded, 640)
			tt.SetDark(theme == "dark")
			tt.SetPreferences(ui.Preferences{ReduceMotion: true})
			tt.Frame()
			mustClick(t, tt, locales.TaskIslandOpenPanel())
			tt.Advance(time.Millisecond)
			win := notchWindowBounds(bounds)
			tt.SetSize(win.Width, win.Height)
			tt.Frame()
			mustLabel(t, tt, expiryText(first.ExpiresAt, now))
			mustLabel(t, tt, expiryText(second.ExpiresAt, now))
			last, ok := tt.Find(locales.TaskIslandTitleLine(taskNumber(3), running[1].Title))
			if !ok || last.Y+last.H > float32(bounds.Height-islandListInset) {
				t.Fatalf("展开后两张卡和三个任务应一次显示，最后一行 %+v，面板 %+v", last, bounds)
			}
			saveIslandScene(t, tt, "1392-approvals-expanded-"+theme)
		})
	}
}

func TestTaskIslandScrollsWithinHalfTheScreen(t *testing.T) {
	for _, theme := range []string{"light", "dark"} {
		t.Run(theme, func(t *testing.T) {
			a := &App{now: time.Now}
			first, second := islandApprovalItems()
			snapshot := appstate.Snapshot{Pending: []appstate.Card{{PendingItem: first}, {PendingItem: second}}}
			for id := int64(1); id <= 12; id++ {
				snapshot.Tasks = append(snapshot.Tasks, heyaapi.Task{
					ID: id, Title: fmt.Sprintf("待处理 %d", id), Status: "idle", Column: "you",
				})
			}
			s := &a.taskIsland
			s.display = mygo.Display{Bounds: mygo.Rectangle{Width: 1280, Height: 800}}
			s.observe(snapshot, nil, a.askOrder(snapshot), time.Now())
			s.expanded = true
			bounds := notchBounds(s.display, islandExpanded, s.bodyHeight(s.rows()))
			// Simulate a native window that has yet to resize to the animated panel.
			tt := ui.NewTester(func(c *ui.Context) { a.notchIslandView(c) }, bounds.Width+2*notchEdge, bounds.Height+60)
			tt.SetDark(theme == "dark")
			tt.Frame()
			last := s.rows()[len(s.rows())-1].task.Title
			firstRow, ok := tt.Find(first.Approval.Label)
			if !ok || firstRow.Y != float32(32+islandListInset) || bounds.Height != 400 {
				t.Fatalf("首行应位于面板内：%+v，面板 %+v", firstRow, bounds)
			}
			if r, ok := tt.Find(last); ok && r.Y < float32(bounds.Height) {
				t.Fatalf("末行一开始应在滚动区之外：%+v", r)
			}
			for range 6 {
				tt.Scroll(160, 120, 0, 300)
				tt.Frame()
			}
			if r, ok := tt.Find(last); !ok || r.Y+r.H != float32(bounds.Height-islandListInset) || r.Y < 32+islandListInset {
				t.Fatalf("滚到底后末行应完全可见并留出下沿，末行 %+v，找到 %v", r, ok)
			}
			if bar, ok := tt.Find(locales.TaskIslandClosePanel()); !ok || bar.Y != 0 {
				t.Fatalf("滚动时标题栏移动了：%+v", bar)
			}
			img := tt.Image()
			//: nothing but the island is drawn, the
			// margin beside it and below its rounded corners stays clear.
			for _, p := range [][2]int{{1, 1}, {1, bounds.Height - 1}, {notchEdge + 2, bounds.Height - 2}} {
				if _, _, _, alpha := img.At(p[0], p[1]).RGBA(); alpha != 0 {
					t.Fatalf("岛外的 %v 不透明", p)
				}
			}
			outside := img.At(notchEdge+bounds.Width/2, bounds.Height+30)
			if img.At(notchEdge+bounds.Width/2, bounds.Height+1) != outside || img.At(notchEdge, bounds.Height-1) != outside {
				t.Fatal("面板下沿或底部圆角之外仍有绘制内容")
			}
			win := notchWindowBounds(bounds)
			tt.SetSize(win.Width, win.Height)
			tt.Frame()
			saveIslandScene(t, tt, "1392-scroll-bottom-"+theme)
		})
	}
}

func saveIslandScene(t *testing.T, tt *ui.Tester, name string) {
	t.Helper()
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatal(err)
		}
		saveShot(t, tt, filepath.Join(dir, name+".png"))
	}
}
