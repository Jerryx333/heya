package main

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"testing"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
)

func (f *testAPI) MoveTask(_ context.Context, id int64, cwd string) (heyaapi.TaskMoved, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.moves = append(f.moves, fmt.Sprintf("%d %s", id, cwd))
	return heyaapi.TaskMoved{Cwd: cwd, Changed: true, Restart: true}, nil
}

// TestTaskDirChipAutoAndMove: a folder heya guessed says so on the
// task's chip, and its menu moves the task: the guess itself, a recent one.
func TestTaskDirChipAutoAndMove(t *testing.T) {
	task := heyaapi.Task{ID: 7, Title: "开单自动识别目录", Status: "idle", CreatedAt: at(-30), Dir: "heya", Cwd: "/srv/code/heya", CwdAuto: "name"}
	api := &testAPI{tasks: []heyaapi.Task{task}, task: heyaapi.TaskDetail{Task: task}, dirs: []string{"/srv/code/aiw", "/srv/code/heya"}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	tt := h.main(t)
	mustClick(t, tt, "开单自动识别目录")
	h.waitUntil(t, "读到任务详情", func(s appstate.Snapshot) bool { return s.Task != nil })
	h.a.state.RefreshTaskDirs(h.a.context())
	h.waitUntil(t, "读到最近目录", func(s appstate.Snapshot) bool { return len(s.TaskDirs) == 2 })
	tt.Frame()
	mustClick(t, tt, "heya · 自动识别")
	tt.Frame()
	mustLabel(t, tt, "文件夹")
	mustLabel(t, tt, "/srv/code/heya")
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		saveShot(t, tt, filepath.Join(dir, "task-cwd-auto.png"))
	}
	mustClick(t, tt, "/srv/code/aiw")
	h.waitUntil(t, "改目录", func(appstate.Snapshot) bool {
		api.mu.Lock()
		defer api.mu.Unlock()
		return len(api.moves) == 1
	})
	// Keeping the guess makes it the owner's.
	tt.Frame()
	mustClick(t, tt, "heya · 自动识别")
	tt.Frame()
	mustClick(t, tt, "/srv/code/heya")
	h.waitUntil(t, "确认目录", func(appstate.Snapshot) bool {
		api.mu.Lock()
		defer api.mu.Unlock()
		return len(api.moves) == 2
	})
	api.mu.Lock()
	defer api.mu.Unlock()
	if want := []string{"7 /srv/code/aiw", "7 /srv/code/heya"}; !reflect.DeepEqual(api.moves, want) {
		t.Fatalf("改错了：%v", api.moves)
	}
}

// A done task, or one given its folder, only shows it.
func TestTaskDirLabel(t *testing.T) {
	if got := taskDirLabel(heyaapi.Task{Dir: "heya", CwdAuto: "path"}); got != "heya · 自动识别" {
		t.Fatalf("got %q", got)
	}
	if got := taskDirLabel(heyaapi.Task{Dir: "heya"}); got != "heya" {
		t.Fatalf("got %q", got)
	}
}
