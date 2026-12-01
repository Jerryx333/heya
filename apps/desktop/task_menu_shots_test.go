package main

import (
	"os"
	"path/filepath"
	"testing"

	"heya/apps/desktop/internal/heyaapi"
)

// TestTaskMenuShots saves the task page's head, and its ⋯ menu open, for
// the evidence page ( 第 2 批): HEYA_SHOT=<dir>.
func TestTaskMenuShots(t *testing.T) {
	shot := os.Getenv("HEYA_SHOT")
	if shot == "" {
		t.Skip("HEYA_SHOT not set")
	}
	task := headerTask()
	folder := t.TempDir()
	task.Status, task.DisplayState, task.Dir, task.Cwd = "running", "", filepath.Base(folder), folder
	h := newTestApp(t, &testAPI{tasks: []heyaapi.Task{task}, task: heyaapi.TaskDetail{Task: task}, review: testReview{local: true, pages: []string{}}}, true)
	h.waitReady(t)
	tt := openHeaderTask(t, h)
	saveShot(t, tt, filepath.Join(shot, "1-header.png"))
	if hasLabel(tt, "任务操作") {
		mustClick(t, tt, "任务操作")
		tt.Frame()
		saveShot(t, tt, filepath.Join(shot, "2-menu.png"))
	}
}
