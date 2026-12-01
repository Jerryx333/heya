package main

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/locales"
)

func TestTaskWaitReasonShots(t *testing.T) {
	for _, scene := range []struct {
		file, word, column, columnReason string
		reason                           heyaapi.WaitReason
	}{
		{"要批", "2 张卡等你批", "you", "card", heyaapi.WaitReason{Kind: "approval"}},
		{"要回答", "要你定", "you", "decide", heyaapi.WaitReason{Kind: "question"}},
		{"要你做", "要你做", "you", "do", heyaapi.WaitReason{Kind: "do"}},
		{"要去B登录", "要去 B 登录", "you", "stuck", heyaapi.WaitReason{Kind: "auth", MachineName: "B"}},
		{"出错", "出错了", "you", "error", heyaapi.WaitReason{Kind: "error"}},
		{"要去B登录-状态可能过时", "要去 B 登录 · 状态可能过时", "you", "stuck", heyaapi.WaitReason{Kind: "auth", MachineName: "B", Stale: true}},
		{"例外-只显示原因", "要去 B 登录", "running", "running", heyaapi.WaitReason{Kind: "auth", MachineName: "B"}},
	} {
		t.Run(scene.file, func(t *testing.T) {
			status := "idle"
			if scene.column == "running" {
				status = "running"
			}
			task := heyaapi.Task{ID: 1372, Title: "核对任务状态", Status: status, Column: scene.column, ColumnReason: scene.columnReason,
				WaitReason: &scene.reason, CreatedAt: at(-2)}
			if scene.column == "you" {
				task.Activity = &heyaapi.TaskActivity{Kind: "you", Reason: scene.columnReason, Why: scene.word}
			}
			h := newTestApp(t, &testAPI{tasks: []heyaapi.Task{task}}, true)
			h.waitReady(t)
			// The connected fake has already loaded the new-task lock options.
			h.a.lock.options = &heyaapi.TaskLockOptions{}
			tt := ui.NewTester(h.a.mainView, 1280, 800)
			tt.SetDark(true)
			tt.Frame()
			mustLabel(t, tt, scene.word)
			if legacy := taskWaitWord(task); scene.column == "you" && legacy != scene.word && hasLabel(tt, legacy) {
				t.Fatalf("row also shows the generic reason %q", legacy)
			}
			if hasLabel(tt, locales.ActionNotConnected()) {
				t.Fatal("connected fixture shows a connection error")
			}
			if dir := os.Getenv("HEYA_SHOT"); dir != "" {
				saveShot(t, tt, filepath.Join(dir, "mac-"+scene.file+".png"))
			}
		})
	}
}
