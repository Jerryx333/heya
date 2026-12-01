package main

import (
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
)

// TestTaskSort: Running, Done and Closed list by what moved last until Date
// created is chosen at the first group's heading, then by start, the pinned
// still first; New reports stays by what moved last; the choice is kept for
// the next start.
func TestTaskSort(t *testing.T) {
	tasks := []heyaapi.Task{
		{ID: 40, Title: "新开的在跑", Status: "running", CreatedAt: at(-5), TurnAt: at(-5)},
		{ID: 12, Title: "早开的在跑", Status: "running", CreatedAt: at(-900), ReportedAt: at(-1), TurnAt: at(-1)},
		{ID: 30, Title: "新开的做完", Status: "idle", DisplayState: "done", CreatedAt: at(-60), ReportedAt: at(-50)},
		{ID: 10, Title: "早开的做完", Status: "idle", DisplayState: "done", CreatedAt: at(-1000), ReportedAt: at(-3)},
		{ID: 5, Title: "置顶的做完", Status: "idle", DisplayState: "done", CreatedAt: at(-2000), ReportedAt: at(-700), Pinned: true},
		{ID: 21, Title: "早开的新回报", Status: "idle", DisplayState: "done", CreatedAt: at(-800), ReportedAt: at(-2), LatestReport: "r21", Unseen: true},
		{ID: 33, Title: "新开的新回报", Status: "idle", DisplayState: "done", CreatedAt: at(-40), ReportedAt: at(-30), LatestReport: "r33", Unseen: true},
		{ID: 8, Title: "新开的关了", Status: "closed", CreatedAt: at(-100), ReportedAt: at(-90)},
		{ID: 3, Title: "早开的关了", Status: "closed", CreatedAt: at(-3000), ReportedAt: at(-4)},
	}
	h := newTestApp(t, &testAPI{tasks: tasks}, true)
	h.waitReady(t)
	h.waitUntil(t, "读到任务", func(s appstate.Snapshot) bool { return len(s.Tasks) == len(tasks) })
	h.a.sessionsClosed, h.a.navFolds[foldClosed] = true, false
	tt := ui.NewTester(h.a.mainView, 1120, 1000)
	tt.Frame()

	reports := func() []int64 {
		var ids []int64
		for _, task := range h.a.reportTasks(h.a.state.Snapshot()) {
			ids = append(ids, task.ID)
		}
		return ids
	}
	// What moved last first: Running, Done with the pinned first, Closed.
	recent := []string{"task:12", "task:40", "task:5", "task:10", "task:30", "task:3", "task:8"}
	if got := taskOrder(h); !slices.Equal(got, recent) {
		t.Fatalf("recent order %q", got)
	}
	if got := reports(); !slices.Equal(got, []int64{21, 33}) {
		t.Fatalf("reports %v", got)
	}
	// One choice, at Running's heading.
	if n := strings.Count(strings.Join(tt.Texts(), "\n"), "最近活动"); n != 1 {
		t.Fatalf("Recent %d times: %q", n, tt.Texts())
	}

	if err := tt.Click("任务排序"); err != nil {
		t.Fatal(err)
	}
	tt.Frame()
	mustLabel(t, tt, "最近活动")
	if err := tt.Click("创建日期"); err != nil {
		t.Fatalf("%v: %q", err, tt.Texts())
	}
	tt.Frame()
	created := []string{"task:40", "task:12", "task:5", "task:30", "task:10", "task:8", "task:3"}
	if got := taskOrder(h); !slices.Equal(got, created) {
		t.Fatalf("created order %q", got)
	}
	// New reports as before.
	if got := reports(); !slices.Equal(got, []int64{21, 33}) {
		t.Fatalf("reports after %v", got)
	}
	if hasLabel(tt, "最近活动") || !hasLabel(tt, "创建时间") {
		t.Fatalf("menu still open or name not changed: %q", tt.Texts())
	}
	if data, _ := os.ReadFile(h.a.taskSortFile); strings.TrimSpace(string(data)) != "created" {
		t.Fatalf("saved %q", data)
	}
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		saveShot(t, tt, filepath.Join(dir, "task-sort-created.png"))
		_ = tt.Click("任务排序")
		tt.Frame()
		saveShot(t, tt, filepath.Join(dir, "task-sort-menu.png"))
		_ = tt.Click("任务排序")
		tt.Frame()
	}

	// The next start lists as chosen; a word not known is what moved last.
	h.a.taskSort = taskSortRecent
	h.a.loadTaskSort()
	if h.a.taskSort != taskSortCreated {
		t.Fatalf("loaded %q", h.a.taskSort)
	}
	if err := tt.Click("任务排序"); err != nil {
		t.Fatal(err)
	}
	tt.Frame()
	if err := tt.Click("最近活动"); err != nil {
		t.Fatal(err)
	}
	tt.Frame()
	if got := taskOrder(h); !slices.Equal(got, recent) {
		t.Fatalf("back to recent %q", got)
	}
	if err := os.WriteFile(h.a.taskSortFile, []byte("bogus\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	h.a.loadTaskSort()
	if h.a.taskSort != taskSortRecent {
		t.Fatalf("bogus loaded %q", h.a.taskSort)
	}
}

// Closed order is independent of reports; old tasks and created order keep their fallback.
func TestClosedTaskOrder(t *testing.T) {
	closeAt := int64(600)
	tasks := []heyaapi.Task{
		{ID: 1, Status: "closed", CreatedAt: 100, ReportedAt: 500, ClosedAt: &closeAt},
		{ID: 2, Status: "stopped", CreatedAt: 200, ReportedAt: 300, ClosedAt: &closeAt},
		{ID: 3, Status: "closed", CreatedAt: 400, ReportedAt: 700},
		{ID: 4, Status: "closed", CreatedAt: 550, ReportedAt: 400},
		{ID: 5, Status: "idle", CreatedAt: 800, ReportedAt: 900, ClosedAt: &closeAt},
	}
	ids := func(tasks []heyaapi.Task) []int64 {
		out := []int64{}
		for _, task := range tasks {
			out = append(out, task.ID)
		}
		return out
	}
	a := &App{}
	active, closed := a.splitTasks(tasks)
	if !slices.Equal(ids(closed), []int64{3, 2, 1, 4}) {
		t.Fatalf("closed: %v", ids(closed))
	}
	if !slices.Equal(ids(active), []int64{5}) {
		t.Fatalf("active: %v", ids(active))
	}
	a.setTaskSort(taskSortCreated)
	_, closed = a.splitTasks(tasks)
	if !slices.Equal(ids(closed), []int64{4, 3, 2, 1}) {
		t.Fatalf("created: %v", ids(closed))
	}
	for i, want := range []int64{600, 600, 700, 550, 900} {
		if got := taskRowAt(tasks[i]); got != want {
			t.Fatalf("row %d: %d != %d", i, got, want)
		}
	}
	tasks[0].Later = true
	if taskRowAt(tasks[0]) != 500 {
		t.Fatal("Later time changed")
	}
}
