package main

import (
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
)

// TestTaskDirWait: a task waiting for its directory says 「等目录」 on
// its row and whom it waits for in its detail; 放行 lets it go ahead.
func TestTaskDirWait(t *testing.T) {
	wait := &heyaapi.TaskDirWait{Dir: "/srv/code/heya", Since: at(-2), Holder: heyaapi.TaskDirHolder{Kind: "task", Task: 12, Title: "改派单守卫"}}
	task := heyaapi.Task{ID: 13, Title: "改任务页", Status: "idle", DisplayState: "working", CreatedAt: at(-30), Dir: "heya", Cwd: "/srv/code/heya", DirWait: wait}
	holder := heyaapi.Task{ID: 12, Title: "改派单守卫", Status: "running", CreatedAt: at(-40), Dir: "heya", Cwd: "/srv/code/heya"}
	api := &testAPI{tasks: []heyaapi.Task{task, holder}, task: heyaapi.TaskDetail{Task: task}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	tt := h.main(t)
	mustLabel(t, tt, dirWaitWord())
	mustClick(t, tt, "改任务页")
	h.waitUntil(t, "读到任务详情", func(s appstate.Snapshot) bool { return s.Task != nil })
	tt.Frame()
	mustClick(t, tt, "等目录 · 等 #12")
	tt.Frame()
	mustLabel(t, tt, "等 #12 改派单守卫 用完 /srv/code/heya：那边这一轮做完就自动开始")
	mustLabel(t, tt, "等目录 · #13 · 30 分钟前")
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		saveShot(t, tt, filepath.Join(dir, "task-dir-wait.png"))
	}
	mustClick(t, tt, "放行：现在就开始")
	h.waitUntil(t, "放行", func(appstate.Snapshot) bool {
		api.mu.Lock()
		defer api.mu.Unlock()
		return len(api.goes) == 1
	})
	api.mu.Lock()
	defer api.mu.Unlock()
	if !reflect.DeepEqual(api.goes, []int64{13}) {
		t.Fatalf("goes = %v", api.goes)
	}
}

func TestDirWaitWords(t *testing.T) {
	queued := heyaapi.TaskDirWait{Dir: "/srv/code/heya", Holder: heyaapi.TaskDirHolder{Kind: "task", Task: 3, Title: "先来的", Queued: true}}
	if got := dirWaitTip(queued); !strings.Contains(got, "#3 先来的（它也在等，排在前面）") {
		t.Fatalf("queued tip = %q", got)
	}
	aiw := heyaapi.TaskDirWait{Dir: "/srv/code/heya", Holder: heyaapi.TaskDirHolder{Kind: "aiw", Seat: "codex"}}
	if dirWaitWho(aiw) != "aiw codex" || !strings.HasPrefix(dirWaitTip(aiw), "等 派给 codex 的单 用完") {
		t.Fatalf("aiw = %q %q", dirWaitWho(aiw), dirWaitTip(aiw))
	}
	left := heyaapi.TaskDirWait{Dir: "/srv/code/heya", Holder: heyaapi.TaskDirHolder{Kind: "task", Task: 4, Title: "跑构建", Background: true}}
	if got := dirWaitTip(left); !strings.HasPrefix(got, "等 #4 跑构建 后台的活 用完") {
		t.Fatalf("background tip = %q", got)
	}
	if word, tip := taskRowWord(heyaapi.Task{Status: "running"}); word != taskStatusWord("running") || tip != "" {
		t.Fatalf("plain row = %q %q", word, tip)
	}
}
