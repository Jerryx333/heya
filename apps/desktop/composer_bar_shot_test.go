package main

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/appstate"

	"heya/apps/desktop/internal/heyaapi"
)

// TestComposerBarShot saves a task page's composer bar, light and dark, for
// the owner's  「这块就不对」: HEYA_SHOT=<dir>. Off by default.
func TestComposerBarShot(t *testing.T) {
	dir := os.Getenv("HEYA_SHOT")
	if dir == "" {
		t.Skip("HEYA_SHOT not set")
	}
	view := composerBarView(t, true)
	for _, dark := range []bool{false, true} {
		tt := ui.NewTester(view, 1700, 900)
		tt.SetDark(dark)
		mustLabel(t, tt, "Opus 5.5 · 中")
		mustLabel(t, tt, "怎么样了")
		name := "bar-light.png"
		if dark {
			name = "bar-dark.png"
		}
		saveShot(t, tt, filepath.Join(dir, name))
	}
}

func composerBarView(t *testing.T, undo bool) func(*ui.Context) {
	t.Helper()
	seat, model, effort := "claude-work", "claude-opus-5-5", "medium"
	task := heyaapi.Task{ID: 1328, Title: "检查UI是否已完成", Status: "idle", DisplayState: "done", Dir: "tasks", Cwd: "/Users/demo/.heya/agent/tasks", Seat: &seat, Model: &model, Effort: &effort, CreatedAt: at(-30), ReportedAt: at(-2)}
	listTask := task
	listTask.Dir = ""
	api := &testAPI{tasks: []heyaapi.Task{listTask}, task: heyaapi.TaskDetail{Task: task, Undo: heyaapi.TaskUndo{Supported: undo, Reason: "not-claude"},
		Timeline: []heyaapi.TaskTimelineEntry{{Kind: "report", At: at(-2), Text: "Mac 这边的界面基本做完了。"}}},
		seats: heyaapi.SeatsResponse{Seats: []heyaapi.Seat{{Name: seat, Label: "干活", Adapter: "claude", CanLead: true}}}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.a.state.RefreshSeats(h.a.context())
	h.waitUntil(t, "读到座位", func(s appstate.Snapshot) bool { return len(s.Seats) == 1 })
	h.a.selectTask(task.ID)
	h.a.state.OpenTask(context.Background(), task.ID)
	h.waitUntil(t, "读到任务详情", func(s appstate.Snapshot) bool { return s.Task != nil && s.Task.Task.ID == task.ID })
	return h.a.mainView
}

func TestTaskComposerBarButtonsOneHeight(t *testing.T) {
	tt := ui.NewTester(composerBarView(t, true), 1700, 900)
	tt.Frame()
	// The buttons' own boxes, not their words: tt.Find gives the text's
	// bounds, which are one height on the old bar too.
	send, ok := tt.AccessByRole(ui.RoleButton, "发送")
	if !ok || send.Bounds.H <= 0 {
		t.Fatal("composer Send has no bounds")
	}
	for _, label := range []string{"撤销", "tasks", "Opus 5.5 · 中", "继续", "中文回答", "怎么样了", "按建议做"} {
		button, ok := tt.AccessByRole(ui.RoleButton, label)
		if !ok || button.Bounds.H <= 0 {
			t.Errorf("%q is no button with bounds", label)
		} else if h, s := button.Bounds.H, send.Bounds.H; h < s-1 || h > s+1 {
			t.Errorf("%q height = %.1f, Send height = %.1f", label, h, s)
		}
	}
}

// The disabled control still tells the owner why, and Send stays inside the
// window when the task composer has to fit at the new-task test's width.
func TestTaskComposerBarFitsNarrowWindow(t *testing.T) {
	const width = 860
	tt := ui.NewTester(composerBarView(t, false), width, 640)
	tt.Frame()
	send, ok := tt.AccessByRole(ui.RoleButton, "发送")
	if !ok || send.Bounds.W <= 0 || send.Bounds.X+send.Bounds.W > width-28 {
		t.Fatalf("Send does not fit: %+v", send)
	}
	undo, ok := tt.AccessByRole(ui.RoleButton, "撤销")
	if !ok || !undo.Disabled || undo.Description != taskUndoReason("not-claude") {
		t.Errorf("disabled Undo should explain why: %+v", undo)
	}
	dir, ok := tt.AccessByRole(ui.RoleButton, "tasks")
	if !ok || !strings.Contains(dir.Description, "/Users/demo/.heya/agent/tasks") {
		t.Errorf("directory tooltip should include its full path: %+v", dir)
	}
	for _, label := range []string{"撤销", "tasks", "Opus 5.5 · 中", "继续", "中文回答", "怎么样了", "按建议做"} {
		if button, ok := tt.AccessByRole(ui.RoleButton, label); ok {
			r, s := button.Bounds, send.Bounds
			if r.X < s.X+s.W && s.X < r.X+r.W && r.Y < s.Y+s.H && s.Y < r.Y+r.H {
				t.Errorf("%q overlaps Send: %v and %v", label, r, s)
			}
		}
	}
}
