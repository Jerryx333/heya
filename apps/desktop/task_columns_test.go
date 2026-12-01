package main

import (
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
)

// heya's four groups: the app draws the column heya
// sends; only 需要你 counts; a finished report not opened is under 需要你 as New
// reports, out of the count, until read; one still running keeps its dot.
func TestFourColumns(t *testing.T) {
	tasks := []heyaapi.Task{
		{ID: 869, Title: "等你点交给 Heya", Status: "idle", DisplayState: "done", Dir: "heya", CreatedAt: at(-90), ReportedAt: at(-20), LatestReport: "r869", Column: "you", ColumnReason: "do"},
		{ID: 887, Title: "另一台余额不足", Status: "idle", DisplayState: "error", Dir: "heya", CreatedAt: at(-60), ReportedAt: at(-30), LatestReport: "r887", Unseen: true, Column: "you", ColumnReason: "error"},
		{ID: 882, Title: "打包换版", Status: "idle", DisplayState: "waiting", Incomplete: true, Dir: "heya", CreatedAt: at(-50), ReportedAt: at(-5), LatestReport: "r882", Unseen: true, Column: "running", ColumnReason: "background",
			Background: []heyaapi.TaskBackground{{Kind: "command", Label: "构建", StartedAt: at(-4)}}},
		{ID: 757, Title: "停在半路的", Status: "idle", DisplayState: "waiting", Incomplete: true, Dir: "heya", CreatedAt: at(-300), ReportedAt: at(-3), Column: "running", ColumnReason: "asking"},
		{ID: 876, Title: "等苹果回信", Status: "idle", DisplayState: "done", Dir: "heya", CreatedAt: at(-900), ReportedAt: at(-200), Column: "waiting", ColumnReason: "scheduled",
			WaitingFor: &heyaapi.TaskWaitingFor{Title: "看苹果回信", At: at(20 * 60)}, WaitReason: &heyaapi.WaitReason{Kind: "external"}},
		{ID: 881, Title: "早做完的", Status: "idle", DisplayState: "done", Dir: "tasks", CreatedAt: at(-120), ReportedAt: at(-40), Column: "done", ColumnReason: "done"},
		{ID: 891, Title: "刚做完没读", Status: "idle", DisplayState: "done", Dir: "tasks", CreatedAt: at(-100), ReportedAt: at(-60), LatestReport: "r891", Unseen: true, Column: "done", ColumnReason: "done"},
	}
	api := &testAPI{tasks: tasks}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.waitUntil(t, "读到任务", func(s appstate.Snapshot) bool { return len(s.Tasks) == len(tasks) })
	h.a.sessionsClosed = true
	tt := ui.NewTester(h.a.mainView, 1120, 1000)
	tt.Frame()
	texts := tt.Texts()
	pos := func(label string) int {
		t.Helper()
		n := slices.Index(texts, label)
		if n < 0 {
			t.Fatalf("no %q in %q", label, texts)
		}
		return n
	}
	if !(pos("需要你") < pos("等你点交给 Heya") && pos("要你做") > 0 && pos("另一台余额不足") < pos("刚做完没读") &&
		pos("刚做完没读") < pos("新回报") && pos("新回报") < pos("进行中") &&
		pos("进行中") < pos("打包换版") && pos("Heya 在问它停在哪") > pos("进行中") && pos("打包换版") < pos("做完了") &&
		pos("做完了") < pos("早做完的") && pos("早做完的") < pos("在等别的") && pos("在等别的") < pos("等苹果回信") && pos("等苹果回信") < pos("明天 11:04 再看 · 看苹果回信")) {
		t.Fatalf("groups out of order: %q", texts)
	}
	if slices.Contains(texts, "未读回报") || slices.Contains(texts, "等你") {
		t.Fatalf("old names: %q", texts)
	}
	s := h.a.state.Snapshot()
	if got := h.a.needsAsking(s); got != 2 || h.a.needsTrayTitle(s) != "2" {
		t.Fatalf("red count %d, want only 等你's two", got)
	}
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		saveShot(t, tt, filepath.Join(dir, "mac-four-columns.png"))
	}
	// Read: the error stays in 需要你, the finished one goes down to 做完了.
	api.mu.Lock()
	api.tasks[1].Unseen, api.tasks[6].Unseen = false, false
	api.mu.Unlock()
	h.a.state.RefreshTasks(t.Context())
	tt.Frame()
	texts = tt.Texts()
	if pos("另一台余额不足") > pos("进行中") || pos("刚做完没读") < pos("做完了") || slices.Contains(texts, "新回报") || countLabel(tt, "没读") != 0 {
		t.Fatalf("reading moved it: %q", texts)
	}
	// Only 等你 rings.
	for _, c := range []struct {
		task  heyaapi.Task
		rings bool
	}{{tasks[0], true}, {tasks[2], false}, {tasks[4], false}, {tasks[6], false}} {
		if taskChimes(c.task) != c.rings {
			t.Errorf("#%d rings %v", c.task.ID, !c.rings)
		}
	}
}

// 在等别的 says what for and when it looks again.
func TestWaitingForLine(t *testing.T) {
	now := time.Date(2026, 11, 15, 12, 0, 0, 0, time.Local)
	ms := func(d time.Duration) int64 { return now.Add(d).UnixMilli() }
	for _, tc := range []struct {
		wait *heyaapi.TaskWaitingFor
		want string
	}{
		{nil, ""},
		{&heyaapi.TaskWaitingFor{Title: "看回信", At: ms(8 * time.Hour)}, "今天 20:00 再看 · 看回信"},
		{&heyaapi.TaskWaitingFor{Title: "看回信", At: ms(32 * time.Hour)}, "明天 20:00 再看 · 看回信"},
		{&heyaapi.TaskWaitingFor{Title: "看回信", At: ms(9*24*time.Hour + 2*time.Hour)}, "11-24 14:00 再看 · 看回信"},
		{&heyaapi.TaskWaitingFor{Title: "看回信", After: 876}, "等 #876 做完 · 看回信"},
	} {
		if got := waitingForLine(heyaapi.Task{WaitingFor: tc.wait}, now); got != tc.want {
			t.Errorf("%+v: %q, want %q", tc.wait, got, tc.want)
		}
	}
}

//: a closed task still represents its open descendants in the server's column.
func TestClosedParentUsesColumn(t *testing.T) {
	a := &App{}
	active, closed := a.splitTasks([]heyaapi.Task{
		{ID: 1, Status: "closed", Column: "you"},
		{ID: 2, Status: "stopped", Column: "running"},
		{ID: 3, Status: "closed", Column: "closed"},
		{ID: 4, Status: "closed"},
	})
	if len(active) != 2 || len(closed) != 2 {
		t.Fatalf("active=%v closed=%v", active, closed)
	}
	for _, task := range active {
		if task.ID != 1 && task.ID != 2 {
			t.Fatalf("unexpected active task %d", task.ID)
		}
	}
}
