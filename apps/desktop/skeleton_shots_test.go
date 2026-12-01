package main

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
)

// TestSkeletonShots: the main window's column and 要事 for the before/after
// pages ( 第 1 批). HEYA_SHOT=<dir>; off by default.
func TestSkeletonShots(t *testing.T) {
	dir := os.Getenv("HEYA_SHOT")
	if dir == "" {
		t.Skip("HEYA_SHOT not set")
	}
	tasks := []heyaapi.Task{
		{ID: 31, Title: "在跑的任务", Status: "running", Dir: "heya", CreatedAt: at(-14), TurnAt: at(-14), Step: stepAt("跑 Mac 端测试", -2)},
		{ID: 26, Title: "做完的任务", Status: "idle", DisplayState: "done", Dir: "tasks", CreatedAt: at(-120), ReportedAt: at(-12)},
		{ID: 17, Title: "置顶的任务", Status: "idle", DisplayState: "done", Dir: "tasks", CreatedAt: at(-600), ReportedAt: at(-36), Pinned: true},
		{ID: 27, Title: "新回报的任务", Status: "idle", DisplayState: "done", Dir: "tasks", CreatedAt: at(-90), ReportedAt: at(-6), LatestReport: "r27", Unseen: true},
		{ID: 1, Title: "关了的任务", Status: "closed", CreatedAt: at(-2)},
	}
	api := &testAPI{tasks: tasks, pending: []heyaapi.PendingItem{approvalItem()}, review: testReview{local: true, pages: []string{"research", "github", "toolkit"}, todos: []heyaapi.Todo{
		{ID: 1, Title: "给房东续租", Detail: "来自每日邮箱报告", Origin: "mac-a 工作记录", CreatedAt: at(-60)},
		{ID: 2, Title: "example-mac-a 的 OpenSSH 升到 9.9p2", Detail: "来自安全漏洞速报", Origin: "mac-a 工作记录", CreatedAt: at(-60)},
	}}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.waitUntil(t, "读到任务", func(s appstate.Snapshot) bool { return len(s.Tasks) == len(tasks) && s.Review.Ready })
	h.a.sessionsShown = false
	h.a.navFolds = map[string]bool{} // the App's own folds
	tt := ui.NewTester(h.a.mainView, 1280, 860)
	shot := func(name string) {
		tt.Frame()
		tt.Frame()
		saveShot(t, tt, filepath.Join(dir, name))
	}
	shot("1-column.png")
	h.a.selectHighlights()
	h.waitUntil(t, "要事", func(s appstate.Snapshot) bool { return s.Highlights.Ready })
	shot("2-highlights.png")
	h.a.selectToday()
	shot("3-today.png")
	h.a.selectReview("review:research")
	shot("4-research.png")
}
