package main

import (
	"context"
	"reflect"
	"testing"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
)

func (f *testAPI) ReopenTask(_ context.Context, id int64) (heyaapi.TaskReopened, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.reopened = append(f.reopened, id)
	for i := range f.tasks {
		if f.tasks[i].ID == id {
			f.tasks[i].Status = "idle"
		}
	}
	f.task.Task.Status = "idle"
	return f.reopenOut, nil
}

// TestReopenClosedTask: a closed task's page offers Reopen instead of
// Close and Terminal; one click reopens it, no dialog, and when heya could not
// go on with the old conversation the page says so.
func TestReopenClosedTask(t *testing.T) {
	for _, status := range []string{"closed", "stopped"} {
		fresh := false
		task := heyaapi.Task{ID: 7, Title: "整理本周提交", Status: status, CreatedAt: at(-30)}
		api := &testAPI{tasks: []heyaapi.Task{task}, task: heyaapi.TaskDetail{Task: task},
			reopenOut: heyaapi.TaskReopened{Status: "idle", Resumed: &fresh, Note: "没能续上原来的对话，已开新对话并带上之前的记录。"}}
		h := newTestApp(t, api, true)
		h.waitReady(t)
		h.a.selectTask(7)
		h.a.state.OpenTask(context.Background(), 7)
		h.waitUntil(t, "task loaded", func(s appstate.Snapshot) bool { return s.Task != nil })
		tt := ui.NewTester(h.a.mainView, 1120, 900)
		tt.Frame()
		if hasLabel(tt, "关闭") || hasLabel(tt, "在终端打开") {
			t.Fatalf("%s task still offers Close or Terminal: %q", status, tt.Texts())
		}
		h.a.confirm = func(title, message, detail, yes string) bool { t.Fatalf("Reopen asked %q", message); return false }
		mustClick(t, tt, "重新打开")
		h.waitUntil(t, "reopened", func(s appstate.Snapshot) bool { return s.Task != nil && s.Task.Task.Status == "idle" })
		tt.Frame()
		api.mu.Lock()
		reopened := append([]int64(nil), api.reopened...)
		api.mu.Unlock()
		if !reflect.DeepEqual(reopened, []int64{7}) {
			t.Fatalf("%s: reopened %v", status, reopened)
		}
		mustLabel(t, tt, "没能续上原来的对话，已开新对话并带上之前的记录。")
		mustLabel(t, tt, "任务操作")
		if hasLabel(tt, "重新打开") {
			t.Fatalf("%s: an open task still offers Reopen", status)
		}
	}
}
