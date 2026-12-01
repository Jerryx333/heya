package main

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
)

func TestNeedsReportsAndTray(t *testing.T) {
	h := newTestApp(t, keyboardTaskAPI(), true)
	h.waitReady(t)
	s := h.a.state.Snapshot()
	s.Tasks = append(s.Tasks,
		heyaapi.Task{ID: 9, Title: "待看回报", Status: "idle", DisplayState: "done", Dir: "/tmp/project", CreatedAt: at(-1)},
		heyaapi.Task{ID: 8, Title: "失败回报", Status: "closed", DisplayState: "error"})
	s.TaskUnread = map[int64]bool{7: true, 8: true, 9: true}
	s.OwnerSessions = []heyaapi.OwnerSession{{ID: "waiting", State: "waiting"}}
	order := h.a.needsOrder(s)
	want := []string{cardSel(openCards(s)[0]), waitingSessionSel("waiting"), reportSel(9), reportSel(8)}
	if !reflect.DeepEqual(order, want) {
		t.Fatalf("Needs you = %q, want %q", order, want)
	}
	// The tray and the heading count what asks: the card and the waiting session, not the reports to read.
	if got := h.a.needsTrayTitle(s); got != "2" {
		t.Fatalf("tray = %q", got)
	}
	h.a.needsOpen = true
	// New reports stay in the group, but only the two asks count.
	tt := ui.NewTester(func(c *ui.Context) { h.a.needsGroup(c, s) }, 320, 650)
	for _, label := range []string{"需要你", "2", "2 条新回报", "待看回报", "project", "出错"} {
		mustLabel(t, tt, label)
	}
	for _, id := range []int64{8, 9} {
		n := 0
		for _, row := range h.a.navOrder(s) {
			if row == taskSel(id) || row == reportSel(id) {
				n++
			}
		}
		if n != 1 {
			t.Fatalf("task %d has %d arrow stops", id, n)
		}
	}
	if got := h.a.needsTrayTitle(appstate.Snapshot{}); got != "" {
		t.Fatalf("empty tray = %q", got)
	}
}

func TestNeedsTaskStaysUntilLeaving(t *testing.T) {
	task := heyaapi.Task{ID: 9, Title: "打开回报", Status: "idle", DisplayState: "done", LatestReport: "r9", Unseen: true, Dir: "/tmp/project"}
	h := newTestApp(t, &testAPI{tasks: []heyaapi.Task{task}, task: heyaapi.TaskDetail{Task: task}}, true)
	h.waitReady(t)
	tt := h.main(t)
	mustLabel(t, tt, "新回报")
	mustClick(t, tt, task.Title)
	s := h.waitUntil(t, "标回报已读", func(s appstate.Snapshot) bool { return !s.TaskUnread[9] })
	if got := h.a.needsOrder(s); !reflect.DeepEqual(got, []string{reportSel(9)}) {
		t.Fatalf("read report moved: %q", got)
	}
	if h.a.navCurrent() != reportSel(9) {
		t.Fatal("highlight did not stay in New reports")
	}
	tt.Frame()
	mustLabel(t, tt, "新回报")
	mustLabel(t, tt, "新回报")
	h.a.selectNew()
	tt.Frame()
	if len(h.a.needsOrder(h.a.state.Snapshot())) != 0 || tt.HasText("新回报") {
		t.Fatal("read report remained after leaving")
	}
	if h.a.needsTrayTitle(h.a.state.Snapshot()) != "" {
		t.Fatal("tray retained read report after leaving")
	}
}

// A read report kept in Needs you leaves it once its task is closed, while
// it is still selected.
func TestNeedsKeptReportLeavesWhenClosed(t *testing.T) {
	task := heyaapi.Task{ID: 9, Title: "打开回报", Status: "idle", DisplayState: "done", LatestReport: "r9", Unseen: true, Dir: "/tmp/project"}
	h := newTestApp(t, &testAPI{tasks: []heyaapi.Task{task}, task: heyaapi.TaskDetail{Task: task}}, true)
	h.waitReady(t)
	tt := h.main(t)
	mustClick(t, tt, task.Title)
	s := h.waitUntil(t, "标回报已读", func(s appstate.Snapshot) bool { return !s.TaskUnread[9] })
	if got := h.a.needsOrder(s); !reflect.DeepEqual(got, []string{reportSel(9)}) {
		t.Fatalf("read report moved: %q", got)
	}
	s.Tasks[0].Status, s.Tasks[0].DisplayState = "closed", ""
	if got := h.a.needsOrder(s); len(got) != 0 {
		t.Fatalf("closed task kept in Needs you: %q", got)
	}
	if h.a.sel != taskSel(9) {
		t.Fatal("closing moved the selection")
	}
}

// A kept report row whose task runs again after the owner's reply shows it
// running, not a stale New report on the accent.
func TestNeedsReportRowAfterReply(t *testing.T) {
	h := newTestApp(t, &testAPI{}, true)
	running := heyaapi.Task{ID: 9, Title: "回复后又在跑", Status: "running", Dir: "/tmp/project"}
	tt := ui.NewTester(func(c *ui.Context) { h.a.taskNavRow(c, running, false, false, true) }, 320, 80)
	tt.Frame()
	mustLabel(t, tt, "进行中")
	if tt.HasText("待看回报") {
		t.Fatal("running task still says New report")
	}
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		saveShot(t, tt, filepath.Join(dir, "report-after-reply.png"))
	}
}

func TestNeedsKeyboardCycleAndFold(t *testing.T) {
	api := keyboardTaskAPI()
	// Reports that ask to decide: Needs you's own rows, so four of them fold (a report only to read is New reports's).
	report := heyaapi.Task{ID: 9, Title: "第一份回报", Status: "idle", DisplayState: "done", Decide: true, LatestReport: "r9", Unseen: true}
	extra := heyaapi.Task{ID: 8, Title: "折起的回报", Status: "idle", DisplayState: "done", Decide: true, LatestReport: "r8", Unseen: true}
	api.tasks = append(api.tasks, report, extra)
	api.sessions = heyaapi.SessionsResponse{Sessions: []heyaapi.OwnerSession{{ID: "waiting", State: "waiting", Repo: "project", Title: "等老板"}}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.a.state.RefreshSessions(context.Background())
	s := h.a.state.Snapshot()
	order := h.a.needsOrder(s)
	if len(order) != 4 {
		t.Fatalf("needs = %q", order)
	}
	tt := h.main(t)
	mustLabel(t, tt, "还有 1 件 ›")
	group := ui.NewTester(func(c *ui.Context) { h.a.needsGroup(c, s) }, 320, 650)
	if group.HasText(extra.Title) {
		t.Fatal("fourth needs row visible while folded")
	}
	nav := h.a.navOrder(s)
	if slices.Contains(nav, reportSel(8)) || slices.Contains(nav, taskSel(8)) {
		t.Fatalf("folded row in arrows: %q", nav)
	}
	// The new task input has focus. Cmd-J must still work.
	if !typing(tt) {
		t.Fatal("new task input should have focus")
	}
	for i, want := range order {
		tt.Key(ui.Cmd, ui.KeyJ)
		if got := h.a.navCurrent(); got != want {
			t.Fatalf("Cmd-J %d = %q, want %q", i, got, want)
		}
	}
	if !h.a.needsOpen {
		t.Fatal("Cmd-J did not expand fourth item")
	}
	tt.Frame()
	mustLabel(t, tt, "收起 ⌄")
	tt.Key(ui.Cmd, ui.KeyJ)
	if h.a.navCurrent() != order[0] {
		t.Fatal("Cmd-J did not wrap to first card")
	}
	// Selecting a folded row directly also expands it.
	h.a.needsOpen = false
	h.a.selectTask(8)
	if !slices.Contains(h.a.navOrder(h.a.state.Snapshot()), reportSel(8)) || !h.a.needsOpen {
		t.Fatal("selected row hidden")
	}
}

func TestNeedsKeyboardEmpty(t *testing.T) {
	h := newTestApp(t, &testAPI{}, true)
	h.waitReady(t)
	tt := h.main(t)
	tt.Type("草稿")
	tt.Key(ui.Cmd, ui.KeyJ)
	if h.a.sel != selNew || h.a.newDraft != "草稿" {
		t.Fatal("empty Needs you changed selection or draft")
	}
}

// A read report that asks the owner to decide stays in Needs you, labeled so,
// and out of the fold for old done tasks.
func TestNeedsTaskAskingToDecide(t *testing.T) {
	h := newTestApp(t, keyboardTaskAPI(), true)
	h.waitReady(t)
	s := h.a.state.Snapshot()
	old := h.a.now().Add(-48 * time.Hour).UnixMilli()
	s.Tasks = append(s.Tasks, heyaapi.Task{ID: 9, Title: "要不要绑域名", Status: "idle", DisplayState: "done", Decide: true, Dir: "/tmp/project", CreatedAt: old, ReportedAt: old})
	s.TaskUnread = map[int64]bool{}
	if order := h.a.needsOrder(s); !slices.Contains(order, reportSel(9)) {
		t.Fatalf("Needs you = %q, want the task asking to decide", order)
	}
	if _, earlier := h.a.splitEarlierTasks(s, s.Tasks); slices.ContainsFunc(earlier, func(task heyaapi.Task) bool { return task.ID == 9 }) {
		t.Fatal("task asking to decide folded away with the old done ones")
	}
	h.a.needsOpen = true
	tt := ui.NewTester(func(c *ui.Context) { h.a.needsGroup(c, s) }, 320, 650)
	mustLabel(t, tt, "要不要绑域名")
	if tt.HasText("待看回报") {
		t.Fatal("task asking to decide labeled New report, want Needs you")
	}
}

// A report in Needs you is not listed again under Tasks or Closed (// 「这种是重复了吧」); the others stay.
func TestNeedsReportNotRepeatedInTasks(t *testing.T) {
	tasks := []heyaapi.Task{
		{ID: 9, Title: "要你看的回报", Status: "idle", DisplayState: "done", LatestReport: "r9", Unseen: true, CreatedAt: at(-1)},
		{ID: 8, Title: "要你定的回报", Status: "idle", DisplayState: "done", Decide: true, CreatedAt: at(-2)},
		{ID: 7, Title: "关了的回报", Status: "closed", DisplayState: "error", LatestReport: "r7", Unseen: true, CreatedAt: at(-3)},
		{ID: 6, Title: "普通任务", Status: "running", CreatedAt: at(-4)},
	}
	h := newTestApp(t, &testAPI{tasks: tasks}, true)
	h.waitReady(t)
	h.a.navFolds[foldClosed] = false
	tt := h.main(t)
	s := h.waitUntil(t, "回报未读", func(s appstate.Snapshot) bool { return s.TaskUnread[9] && s.TaskUnread[7] })
	tt.Frame()
	for _, title := range []string{"要你看的回报", "要你定的回报", "关了的回报", "普通任务"} {
		if n := countLabel(tt, title); n != 1 {
			t.Fatalf("%s shown %d times", title, n)
		}
	}
	if got := withoutTasks(s.Tasks, nil); &got[0] != &s.Tasks[0] {
		t.Fatal("nothing to drop still copied")
	}
	if got := withoutTasks(tasks[:1], tasks[:1]); len(got) != 0 {
		t.Fatalf("dropped all = %v", got)
	}
}

// An open task whose last turn errored is in Needs you with why, read or not,
// and not in Done; a closed one stays under Closed, and a new turn moves
// it back to Running.
func TestNeedsFailedTask(t *testing.T) {
	tasks := []heyaapi.Task{
		{ID: 9, Title: "出错的任务", Status: "idle", DisplayState: "error", Stuck: "会话没起来，多半卡在确认框上，发一句话会重开", CreatedAt: at(-1)},
		{ID: 8, Title: "做完的任务", Status: "idle", DisplayState: "done", CreatedAt: at(-2)},
		{ID: 7, Title: "关了的出错任务", Status: "closed", DisplayState: "error", CreatedAt: at(-3)},
	}
	h := newTestApp(t, &testAPI{tasks: tasks}, true)
	h.waitReady(t)
	tt := h.main(t)
	s := h.waitUntil(t, "任务", func(s appstate.Snapshot) bool { return len(s.Tasks) == 3 })
	tt.Frame()
	order := h.a.needsOrder(s)
	if !slices.Contains(order, reportSel(9)) || slices.Contains(order, reportSel(8)) || slices.Contains(order, reportSel(7)) {
		t.Fatalf("Needs you = %q, want only the open errored task", order)
	}
	mustLabel(t, tt, "会话没起来，多半卡在确认框上，发一句话会重开")
	if n := countLabel(tt, "出错的任务"); n != 1 {
		t.Fatalf("errored task shown %d times, want once in Needs you", n)
	}
	if !tt.HasText("做完了") || !tt.HasText("做完的任务") {
		t.Fatal("the finished task left Done")
	}
	s.Tasks[0].Status, s.Tasks[0].DisplayState = "running", "working"
	if slices.Contains(h.a.needsOrder(s), reportSel(9)) {
		t.Fatal("a new turn kept the task in Needs you")
	}
}

// TestInterimReportStaysInRunning: a task that reported on the way and still
// has an agent running stays in Running, not New reports, and only a report
// the owner has to act on chimes.
func TestInterimReportStaysInRunning(t *testing.T) {
	api := &testAPI{tasks: []heyaapi.Task{
		{ID: 7, Title: "还在查的任务", Status: "idle", DisplayState: "done", LatestReport: "r7", Unseen: true, CreatedAt: at(-5),
			Background: []heyaapi.TaskBackground{{Kind: "agent", Label: "查代码"}}},
	}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	tt := h.main(t)
	mustLabel(t, tt, "进行中")
	if tt.HasText("新回报") || tt.HasText("新回报") {
		t.Fatal("an interim report went to New reports")
	}
	for task, want := range map[*heyaapi.Task]bool{
		{DisplayState: "done", Unseen: true}:               false,
		{DisplayState: "done", Unseen: true, Decide: true}: true,
		{DisplayState: "error"}:                            true,
	} {
		if taskChimes(*task) != want {
			t.Fatalf("chime for %+v: want %v", *task, want)
		}
	}
}

// Needs you scrolls with the groups under it, not pinned above them: opened,
// it left the list below too little room.
func TestNeedsScrollsWithTheList(t *testing.T) {
	api := &testAPI{}
	for i := int64(1); i <= 6; i++ {
		api.tasks = append(api.tasks, heyaapi.Task{ID: 100 + i, Title: fmt.Sprintf("要你定 %d", i), Status: "idle", Column: "you", Decide: true, CreatedAt: at(-60)})
	}
	for i := int64(1); i <= 30; i++ {
		api.tasks = append(api.tasks, heyaapi.Task{ID: i, Title: fmt.Sprintf("在跑任务 %d", i), Status: "running", Column: "running", CreatedAt: at(-30)})
	}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.a.selectNew()
	h.a.needsOpen = true
	tt := ui.NewTester(h.a.mainView, 1280, 700)
	tt.Frame()
	heading, ok := tt.Find("需要你")
	if !ok {
		t.Fatalf("看不到需要你：%q", tt.Texts())
	}
	running, ok := tt.Find("进行中")
	if !ok || running.W == 0 || running.Y > 700 {
		t.Fatalf("展开的需要你把进行中挤到看不见：%+v", running)
	}
	// Scroll in the middle of the column: Needs you goes up with the groups under it.
	tt.Scroll(150, 450, 0, 300)
	tt.Frame()
	if moved, visible := tt.Find("进行中"); !visible || moved.Y >= running.Y {
		t.Fatalf("列表没滚：%+v → %+v", running, moved)
	}
	if moved, visible := tt.Find("需要你"); visible && moved.W > 0 && moved.Y >= heading.Y {
		t.Fatalf("需要你没跟着列表滚：%+v → %+v", heading, moved)
	}
}
