package main

import (
	"context"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
)

// PinTask is heya's PUT /api/tasks/<id>/pin: the list it gives next has it.
func (f *testAPI) PinTask(_ context.Context, id int64, pinned bool) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.pinErr != nil {
		return f.pinErr
	}
	for i := range f.tasks {
		if f.tasks[i].ID == id {
			f.tasks[i].Pinned = pinned
		}
	}
	return nil
}

// taskOrder is the task rows in the left column, top to bottom.
func taskOrder(h *testApp) []string {
	var out []string
	for _, id := range h.a.navOrder(h.a.state.Snapshot()) {
		if strings.HasPrefix(id, "task:") {
			out = append(out, id)
		}
	}
	return out
}

func pinnedIs(id int64, pinned bool) func(appstate.Snapshot) bool {
	return func(s appstate.Snapshot) bool {
		return slices.ContainsFunc(s.Tasks, func(task heyaapi.Task) bool { return task.ID == id && task.Pinned == pinned })
	}
}

// TestPinTaskToTop: a task's context menu pins it with heya, and the list
// puts it above the ones that moved since; an old done one pinned stays out
// of Earlier; a closed one has no Pin; Unpin puts it back in its place
//.
func TestPinTaskToTop(t *testing.T) {
	api := &testAPI{tasks: []heyaapi.Task{
		{ID: 1, Title: "很早做完的任务", Status: "idle", DisplayState: "done", CreatedAt: at(-3 * 24 * 60)},
		{ID: 2, Title: "中间的任务", Status: "running", CreatedAt: at(-60)},
		{ID: 3, Title: "最新的任务", Status: "running", CreatedAt: at(-5)},
		{ID: 4, Title: "关了的任务", Status: "closed", CreatedAt: at(-2)},
	}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.waitUntil(t, "读到任务", func(s appstate.Snapshot) bool { return len(s.Tasks) == 4 })
	if got := taskOrder(h); !slices.Equal(got, []string{"task:3", "task:2"}) {
		t.Fatalf("置顶前 %q", got)
	}
	tt := h.main(t)
	menu := func(title, item string) {
		t.Helper()
		tt.Frame()
		if err := tt.RightClick(title); err != nil {
			t.Fatal(err)
		}
		tt.Frame()
		mustChoose(t, tt, item)
	}
	menu("中间的任务", "置顶")
	h.waitUntil(t, "置顶后重读", pinnedIs(2, true))
	if got := taskOrder(h); !slices.Equal(got, []string{"task:2", "task:3"}) {
		t.Fatalf("置顶后 %q", got)
	}

	// The menu on the row leaves its click as it was: it opens the task.
	mustClick(t, tt, "最新的任务")
	if h.a.sel != taskSel(3) {
		t.Fatalf("左键没选中：%q", h.a.sel)
	}

	// An old done task pinned leaves Earlier for the top of Done, under what
	// runs: the pinned go first in their own group.
	h.a.tasksEarlierOpen = true
	menu("很早做完的任务", "置顶")
	h.waitUntil(t, "置顶旧任务后重读", pinnedIs(1, true))
	h.a.tasksEarlierOpen = false
	if got := taskOrder(h); !slices.Equal(got, []string{"task:2", "task:3", "task:1"}) {
		t.Fatalf("置顶旧任务后 %q", got)
	}
	tt.Frame()
	if !hasLabel(tt, "很早做完的任务") {
		t.Fatal("置顶的旧任务还收在 Earlier 里")
	}

	// A closed task has no Pin.
	h.a.navFolds[foldClosed] = false
	tt.Frame()
	if err := tt.RightClick("关了的任务"); err == nil {
		tt.Frame()
		if hasLabel(tt, "置顶") {
			t.Fatal("关了的任务也能置顶")
		}
	}
	h.a.navFolds[foldClosed] = true

	// Unpin puts it back where its time says in Running; the pinned old one
	// stays on top of Done.
	menu("中间的任务", "取消置顶")
	h.waitUntil(t, "取消置顶后重读", pinnedIs(2, false))
	if got := taskOrder(h); !slices.Equal(got, []string{"task:3", "task:2", "task:1"}) {
		t.Fatalf("取消置顶后 %q", got)
	}
}

// TestPinErrorShowsInTheColumn: a pin that fails says so under Tasks, where it
// was asked, though the page open is the main chat; a click puts it away
// (：失败原先写进任务详情的错误行，没打开那个任务就看不到).
func TestPinErrorShowsInTheColumn(t *testing.T) {
	api := &testAPI{tasks: []heyaapi.Task{{ID: 2, Title: "要置顶的任务", Status: "running", CreatedAt: at(-5)}},
		pinErr: &heyaapi.Error{Status: 404, Code: "not-found"}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.waitUntil(t, "读到任务", func(s appstate.Snapshot) bool { return len(s.Tasks) == 1 })
	h.a.selectChat()
	tt := h.main(t)
	if err := tt.RightClick("要置顶的任务"); err != nil {
		t.Fatal(err)
	}
	tt.Frame()
	mustChoose(t, tt, "置顶")
	const want = "#2 没置顶成：已经不在了"
	for deadline := time.Now().Add(2 * time.Second); !hasLabel(tt, want); tt.Frame() {
		if time.Now().After(deadline) {
			t.Fatalf("没看到置顶失败的提示：%q", tt.Texts())
		}
		time.Sleep(5 * time.Millisecond)
	}
	if h.a.sel != selChat {
		t.Fatalf("失败把页面换走了：%q", h.a.sel)
	}
	mustClick(t, tt, want)
	if hasLabel(tt, want) {
		t.Fatal("点了提示还在")
	}
}

// LaterTask is heya's PUT /api/tasks/<id>/later: the list it gives next has it.
func (f *testAPI) LaterTask(_ context.Context, id int64, later bool) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	for i := range f.tasks {
		if f.tasks[i].ID == id {
			f.tasks[i].Later = later
		}
	}
	return nil
}

func laterIs(id int64, later bool) func(appstate.Snapshot) bool {
	return func(s appstate.Snapshot) bool {
		return slices.ContainsFunc(s.Tasks, func(task heyaapi.Task) bool { return task.ID == id && task.Later == later })
	}
}

// TestSaveForLater: Save for Later moves a done task and a closed one under
// Later, below Done; one that runs stays in Running while it runs; Remove
// from Later puts it back.
func TestSaveForLater(t *testing.T) {
	api := &testAPI{tasks: []heyaapi.Task{
		{ID: 1, Title: "做完的任务", Status: "idle", DisplayState: "done", CreatedAt: at(-30)},
		{ID: 2, Title: "在跑的任务", Status: "running", CreatedAt: at(-20)},
		{ID: 3, Title: "关了的任务", Status: "closed", CreatedAt: at(-10)},
		{ID: 4, Title: "另一个做完的", Status: "idle", DisplayState: "done", CreatedAt: at(-5)},
	}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.waitUntil(t, "读到任务", func(s appstate.Snapshot) bool { return len(s.Tasks) == 4 })
	tt := h.main(t)
	menu := func(title, item string) {
		t.Helper()
		tt.Frame()
		if err := tt.RightClick(title); err != nil {
			t.Fatal(err)
		}
		tt.Frame()
		mustChoose(t, tt, item)
	}
	tt.Frame()
	if hasLabel(tt, "稍后") {
		t.Fatal("没放任何任务就有 Later")
	}
	menu("做完的任务", "稍后看")
	h.waitUntil(t, "放进稍后看后重读", laterIs(1, true))
	if got := taskOrder(h); !slices.Equal(got, []string{"task:2", "task:4", "task:1"}) {
		t.Fatalf("放进稍后看后 %q", got)
	}
	tt.Frame()
	if !hasLabel(tt, "稍后") {
		t.Fatalf("没看到 Later 分组：%q", tt.Texts())
	}

	// A closed one goes to Later too, and stays listed there with Closed folded.
	h.a.navFolds[foldClosed] = false
	menu("关了的任务", "稍后看")
	h.waitUntil(t, "关了的放进稍后看后重读", laterIs(3, true))
	h.a.navFolds[foldClosed] = true
	if got := taskOrder(h); !slices.Equal(got, []string{"task:2", "task:4", "task:3", "task:1"}) {
		t.Fatalf("关了的放进稍后看后 %q", got)
	}

	// One running stays in Running; done, it would be under Later.
	menu("在跑的任务", "稍后看")
	h.waitUntil(t, "在跑的放进稍后看后重读", laterIs(2, true))
	if got := taskOrder(h); !slices.Equal(got, []string{"task:2", "task:4", "task:3", "task:1"}) {
		t.Fatalf("在跑的放进稍后看后 %q", got)
	}

	menu("做完的任务", "移出稍后看")
	h.waitUntil(t, "移出稍后看后重读", laterIs(1, false))
	if got := taskOrder(h); !slices.Equal(got, []string{"task:2", "task:4", "task:1", "task:3"}) {
		t.Fatalf("移出稍后看后 %q", got)
	}
}

// TestLaterShots draws the column with Later under Done, light and dark, when
// HEYA_SHOT=<dir>.
func TestLaterShots(t *testing.T) {
	dir := os.Getenv("HEYA_SHOT")
	if dir == "" {
		t.Skip("HEYA_SHOT not set")
	}
	api := &testAPI{tasks: []heyaapi.Task{
		{ID: 714, Title: "Heya 设置都让 AI 能配", Status: "running", CreatedAt: at(-1)},
		{ID: 716, Title: "支持收起顶部区域", Status: "idle", DisplayState: "done", CreatedAt: at(-5)},
		{ID: 674, Title: "添加英语多人在线学习功能", Status: "idle", DisplayState: "done", CreatedAt: at(-7), Later: true},
		{ID: 697, Title: "回测并优化分享的策略", Status: "closed", CreatedAt: at(-240), Later: true},
		{ID: 343, Title: "评估填埋场渗漏监测抽水需求", Status: "closed", CreatedAt: at(-60)},
	}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.waitUntil(t, "读到任务", func(s appstate.Snapshot) bool { return len(s.Tasks) == 5 })
	for _, dark := range []bool{false, true} {
		tt := h.main(t)
		tt.SetDark(dark)
		tt.Frame()
		tt.Frame()
		name := "later-light.png"
		if dark {
			name = "later-dark.png"
		}
		saveShot(t, tt, filepath.Join(dir, name))
	}
}

// TestReportRowMenu: a row in New reports pins and keeps for later like the
// task's own row, which is not listed until it is read.
func TestReportRowMenu(t *testing.T) {
	api := &testAPI{tasks: []heyaapi.Task{
		{ID: 9, Title: "等看的回报", Status: "idle", DisplayState: "done", LatestReport: "r9", Unseen: true, CreatedAt: at(-5)},
	}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	tt := h.main(t)
	mustLabel(t, tt, "新回报")
	menu := func(item string) {
		t.Helper()
		tt.Frame()
		if err := tt.RightClick("等看的回报"); err != nil {
			t.Fatal(err)
		}
		tt.Frame()
		mustChoose(t, tt, item)
	}
	menu("置顶")
	h.waitUntil(t, "回报行置顶后重读", pinnedIs(9, true))
	menu("稍后看")
	h.waitUntil(t, "回报行放进稍后看后重读", laterIs(9, true))
}
