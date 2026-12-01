package main

import (
	"os"
	"path/filepath"
	"testing"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
)

// TestTaskReadingShowsSkeleton: a task whose record heya has not sent yet
// shows grey stand-ins named 读取中… for assistive technology, not the line
// 读取中…; the record replaces them when it comes.
func TestTaskReadingShowsSkeleton(t *testing.T) {
	api := &testAPI{tasks: []heyaapi.Task{{ID: 7, Title: "整理本周提交", Status: "running", CreatedAt: at(-30), Dir: "/tmp/report"}},
		taskBlock: make(chan struct{})}
	api.task = heyaapi.TaskDetail{
		Task:     heyaapi.Task{ID: 7, Title: "整理本周提交", Status: "running", CreatedAt: at(-30), Dir: "/tmp/report"},
		Timeline: []heyaapi.TaskTimelineEntry{{Kind: "report", At: at(-1), Text: "已完成四个仓库"}},
	}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	tt := h.main(t)
	h.a.dispatch = func(fn func()) { go fn() } // the read waits on heya, the window does not
	mustClick(t, tt, "整理本周提交")
	h.waitUntil(t, "开始读任务", func(s appstate.Snapshot) bool { return s.TaskID == 7 })
	tt.Frame()
	// The stand-ins carry the name; the page has no text of it (seen in the shot).
	mustLabel(t, tt, "读取中…")
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		saveShot(t, tt, filepath.Join(dir, "task-skeleton-light.png"))
		tt.SetDark(true)
		tt.Frame()
		saveShot(t, tt, filepath.Join(dir, "task-skeleton-dark.png"))
		tt.SetDark(false)
	}
	close(api.taskBlock)
	h.waitUntil(t, "读到任务详情", func(s appstate.Snapshot) bool { return s.Task != nil })
	tt.Frame()
	if !tt.HasText("已完成四个仓库") || hasLabel(tt, "读取中…") {
		t.Errorf("记录到了骨架还在：%q", tt.Texts())
	}
}

// TestReopenedTaskShowsTheKeptRecordQuietly: a task seen before shows its
// last record at once while heya is read again, without 按建议做 on
// it (it may be answered already, codex 评审); heya's record brings it back.
func TestReopenedTaskShowsTheKeptRecordQuietly(t *testing.T) {
	api := &testAPI{tasks: []heyaapi.Task{
		{ID: 7, Title: "整理本周提交", Status: "idle", CreatedAt: at(-30), Decide: true, Advice: true},
		{ID: 8, Title: "看看日志", Status: "idle", CreatedAt: at(-20)}}}
	api.task = heyaapi.TaskDetail{Task: api.tasks[0], Timeline: []heyaapi.TaskTimelineEntry{
		{Kind: "report", At: at(-1), Text: "改好了。\n\n要你定：推不推？我建议推。"}}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	tt := h.main(t)
	h.a.dispatch = func(fn func()) { go fn() }
	mustClick(t, tt, "整理本周提交")
	h.waitUntil(t, "读到 #7", func(s appstate.Snapshot) bool { return s.Task != nil && s.Task.Task.ID == 7 && !s.TaskLoading })
	tt.Frame()
	mustLabel(t, tt, "按建议做")
	mustClick(t, tt, "看看日志")
	h.waitUntil(t, "开了 #8", func(s appstate.Snapshot) bool { return s.TaskID == 8 && !s.TaskLoading })

	api.mu.Lock()
	api.taskBlock = make(chan struct{})
	api.mu.Unlock()
	mustClick(t, tt, "整理本周提交")
	h.waitUntil(t, "重开 #7", func(s appstate.Snapshot) bool { return s.TaskID == 7 })
	tt.Frame()
	if !tt.HasText("推不推？我建议推。") || hasLabel(tt, "按建议做") {
		t.Errorf("重开应先显示上次的记录、不带按建议做：%q", tt.Texts())
	}
	close(api.taskBlock)
	h.waitUntil(t, "读回 #7", func(s appstate.Snapshot) bool { return s.TaskID == 7 && !s.TaskLoading })
	tt.Frame()
	mustLabel(t, tt, "按建议做")
}
