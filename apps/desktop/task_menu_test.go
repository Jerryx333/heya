package main

import (
	"path/filepath"
	"slices"
	"testing"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
)

// A task's ⋯ on its page and the right-click on its row give the same list
// ( 第 2 批): pin, later, copy the number, Finder, then close under a
// hairline; Finder only for a folder on this Mac.
func TestTaskMenu(t *testing.T) {
	folder := t.TempDir()
	// The list has the folder's last name; the detail its whole path.
	here := heyaapi.Task{ID: 41, Title: "本机的任务", Status: "running", CreatedAt: at(-5), Dir: filepath.Base(folder)}
	away := heyaapi.Task{ID: 42, Title: "别的电脑上的任务", Status: "running", CreatedAt: at(-6), Dir: "dir",
		Computer: &heyaapi.TaskComputer{Name: "example-mac-a"}}
	detail := here
	detail.Cwd = folder
	// heya on this Mac: its local-only pages answer (review.local).
	api := &testAPI{tasks: []heyaapi.Task{here, away}, task: heyaapi.TaskDetail{Task: detail}, review: testReview{local: true, pages: []string{}}}
	h := newTestApp(t, api, true)
	var revealed []string
	h.a.reveal = func(dir string) { revealed = append(revealed, dir) }
	h.waitReady(t)
	h.waitUntil(t, "review read", func(s appstate.Snapshot) bool { return s.Review.Ready })
	tt := h.main(t)
	mustClick(t, tt, "本机的任务")
	h.waitUntil(t, "task loaded", func(s appstate.Snapshot) bool { return s.Task != nil })
	tt.Frame()
	mustClick(t, tt, "任务操作")
	tt.Frame()
	want := []string{"置顶", "稍后看", "复制编号 #41", "在访达中打开目录", "关闭任务"}
	for _, item := range want {
		mustLabel(t, tt, item)
	}
	mustClick(t, tt, "复制编号 #41")
	tt.Frame()
	if got := tt.Clipboard(); got != "#41" {
		t.Fatalf("copied %q", got)
	}
	if hasLabel(tt, "在访达中打开目录") {
		t.Fatal("the menu stays open after an item")
	}
	mustClick(t, tt, "任务操作")
	tt.Frame()
	mustClick(t, tt, "在访达中打开目录")
	if !slices.Equal(revealed, []string{folder}) {
		t.Fatalf("revealed %v", revealed)
	}

	// The row's right-click: the same items, the shortcut after close.
	if err := tt.RightClick("本机的任务"); err != nil {
		t.Fatal(err)
	}
	tt.Frame()
	for _, item := range []string{"置顶", "稍后看", "复制编号 #41", "在访达中打开目录", "关闭任务  " + closeTaskKey} {
		mustLabel(t, tt, item)
	}

	// Elsewhere its folder is not here: Finder is greyed for a task moved to
	// another computer, one on another Mac, one whose page is not loaded,
	// and while heya is on another Mac; ⌘⇧W is only written for the open task.
	finder := func(task heyaapi.Task) taskAction {
		t.Helper()
		actions := h.a.taskActions(task, 0)
		i := slices.IndexFunc(actions, func(a taskAction) bool { return a.label == "在访达中打开目录" })
		if i < 0 {
			t.Fatalf("no Finder: %+v", actions)
		}
		return actions[i]
	}
	onMac := detail
	onMac.Machine = "example-mac-a"
	for name, task := range map[string]heyaapi.Task{"computer": away, "machine": onMac} {
		if !finder(task).disabled {
			t.Fatalf("Finder for a task on %s", name)
		}
	}
	other := away
	other.Computer = nil
	if !finder(other).disabled {
		t.Fatal("Finder for a row whose page is not loaded")
	}
	if close := h.a.taskActions(other, 0); close[len(close)-1].key != "" {
		t.Fatal("another row's 关闭任务 says ⌘⇧W")
	}
	if dirHere(folder, true) != "" || dirHere(filepath.Base(folder), false) != "" || dirHere(folder, false) != folder {
		t.Fatal("dirHere: heya away, a bare name, or the folder itself")
	}
	// A closed task: no pin, no close; later, copy and Finder stay.
	closed := here
	closed.Status = "closed"
	var labels []string
	for _, a := range h.a.taskActions(closed, 0) {
		labels = append(labels, a.label)
	}
	if !slices.Equal(labels, []string{"稍后看", "复制编号 #41", "在访达中打开目录"}) {
		t.Fatalf("closed: %q", labels)
	}
}
