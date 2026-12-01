package main

import (
	"bytes"
	"context"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/locales"
)

func stepAt(summary string, minutes int) *heyaapi.TaskStep {
	return &heyaapi.TaskStep{Summary: summary, At: at(minutes)}
}

// TestTaskUnderwayLine: a running row says its step; once nothing new has
// happened for half an hour, how long first, from the step or, when a restart
// forgot the steps, from when the turn began.
func TestTaskUnderwayLine(t *testing.T) {
	for _, tc := range []struct {
		name  string
		task  heyaapi.Task
		line  string
		stale bool
	}{
		{"step", heyaapi.Task{Status: "running", TurnAt: at(-50), Step: stepAt("跑 Mac 端测试", -2)}, "跑 Mac 端测试", false},
		{"no step yet", heyaapi.Task{Status: "running", TurnAt: at(-3)}, "还在做", false},
		{"older server", heyaapi.Task{Status: "running"}, "还在做", false},
		{"step gone quiet", heyaapi.Task{Status: "running", TurnAt: at(-18 * 60), Step: stepAt("丢掉工作区改动", -9*60-50)}, "9 小时 50 分没新动作 · 丢掉工作区改动", true},
		{"restart forgot the step", heyaapi.Task{Status: "running", TurnAt: at(-40)}, "40 分没新动作", true},
		{"just under", heyaapi.Task{Status: "running", TurnAt: at(-29), Step: stepAt("等评审", -29)}, "等评审", false},
		{"child at work", heyaapi.Task{Status: "idle", ColumnReason: "child", ChildRunning: &heyaapi.TaskChildRunning{ID: 1041, Title: "改 iPhone 任务行", Step: "跑测试"}}, "子任务在跑 · 改 iPhone 任务行 · 跑测试", false},
		{"child waiting", heyaapi.Task{Status: "idle", ColumnReason: "child", ChildRunning: &heyaapi.TaskChildRunning{ID: 1041, Title: "评审", Column: "waiting", Step: "旧步骤"}}, "子任务在等别的 · 评审", false},
		{"child at work, no step", heyaapi.Task{Status: "idle", ColumnReason: "child", ChildRunning: &heyaapi.TaskChildRunning{ID: 1041, Title: "改 iPhone 任务行"}}, "子任务在跑 · 改 iPhone 任务行", false},
		{"left running", heyaapi.Task{Status: "idle", Background: []heyaapi.TaskBackground{{Label: "xcodebuild", StartedAt: at(-50)}}}, "后台在跑：命令 1 个", false},
		{"closing", heyaapi.Task{Status: "closing", TurnAt: at(-90)}, "正在关闭", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := taskUnderwayLine(tc.task, testNow); got != tc.line {
				t.Errorf("line %q, want %q", got, tc.line)
			}
			if got := taskStale(tc.task, testNow); got != tc.stale {
				t.Errorf("stale %v, want %v", got, tc.stale)
			}
		})
	}
}

// TestTaskGroups: under Needs you, Running then Done, each with its count;
// a running row says its step instead of the word, a stale one in danger with
// the clock; a done row has no word; Up and Down go the same way (// 「我们现在的done其实我没办法一眼看出来；running也没法一眼看出来」).
func TestTaskGroups(t *testing.T) {
	tasks := []heyaapi.Task{
		{ID: 31, Title: "在跑的任务", Status: "running", Dir: "heya", CreatedAt: at(-14), TurnAt: at(-14), Step: stepAt("跑 Mac 端测试", -2)},
		{ID: 26, Title: "做完的任务", Status: "idle", DisplayState: "done", Dir: "tasks", CreatedAt: at(-120), ReportedAt: at(-12)},
		{ID: 17, Title: "置顶的任务", Status: "idle", DisplayState: "done", Dir: "tasks", CreatedAt: at(-600), ReportedAt: at(-36), Pinned: true},
		{ID: 66, Title: "卡住的任务", Status: "running", Dir: "heya", CreatedAt: at(-18 * 60), ReportedAt: at(-10 * 60), TurnAt: at(-10 * 60), Step: stepAt("丢掉工作区改动", -9*60-50)},
		{ID: 27, Title: "新回报的任务", Status: "idle", DisplayState: "done", Dir: "tasks", CreatedAt: at(-90), ReportedAt: at(-6), LatestReport: "r27", Unseen: true},
		{ID: 1, Title: "关了的任务", Status: "closed", CreatedAt: at(-2)},
	}
	api := &testAPI{tasks: tasks}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.waitUntil(t, "读到任务", func(s appstate.Snapshot) bool { return len(s.Tasks) == len(tasks) })
	h.a.sessionsClosed = true
	tt := ui.NewTester(h.a.mainView, 1120, 1000)
	tt.Frame()

	texts := tt.Texts()
	pos := func(label string) int {
		t.Helper()
		n := slices.Index(texts, label)
		if n < 0 {
			t.Fatalf("no %q in %q", label, texts)
		}
		return n
	}
	// 需要你 with the new report ( 第 1 批: 新回报 is a row of 需要你, its word on the row), then Running with the two under way, then Done with the rest.
	if !(pos("需要你") < pos("新回报的任务") && pos("新回报的任务") < pos("新回报") && pos("新回报") < pos("进行中") &&
		pos("进行中") < pos("在跑的任务") && pos("在跑的任务") < pos("卡住的任务") && pos("卡住的任务") < pos("做完了") &&
		pos("做完了") < pos("置顶的任务") && pos("置顶的任务") < pos("做完的任务")) {
		t.Fatalf("groups out of order: %q", texts)
	}
	if texts[pos("进行中")+1] != "2" || texts[pos("做完了")+1] != "2" {
		t.Fatalf("group counts: %q", texts)
	}
	// The running row says its step, the stale one how long nothing happened.
	mustLabel(t, tt, "跑 Mac 端测试")
	mustLabel(t, tt, "9 小时 50 分没新动作 · 丢掉工作区改动")
	// No word on the rows of Running and Done: their group says it; only
	// Needs you keeps its word.
	if n := strings.Count(strings.Join(texts, "\n"), "进行中"); n != 1 {
		t.Fatalf("Running %d times: %q", n, texts)
	}
	if n := strings.Count(strings.Join(texts, "\n"), "做完了"); n != 1 {
		t.Fatalf("Done %d times: %q", n, texts)
	}
	mustLabel(t, tt, "新回报")

	// Up and Down go Running first, then Done, the pinned first in it.
	if got := taskOrder(h); !slices.Equal(got, []string{"task:31", "task:66", "task:17", "task:26"}) {
		t.Fatalf("order %q", got)
	}
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		for _, dark := range []bool{false, true} {
			tt.SetDark(dark)
			tt.Frame()
			name := "task-groups-light.png"
			if dark {
				name = "task-groups-dark.png"
			}
			saveShot(t, tt, filepath.Join(dir, name))
		}
	}

	// Nothing running: no Running heading; Done alone.
	api.mu.Lock()
	api.tasks = []heyaapi.Task{tasks[1]}
	api.mu.Unlock()
	h.a.state.RefreshTasks(context.Background())
	h.waitUntil(t, "只剩做完的", func(s appstate.Snapshot) bool { return len(s.Tasks) == 1 })
	tt.Frame()
	if hasLabel(tt, "进行中") || !hasLabel(tt, "做完了") {
		t.Fatalf("one done task: %q", tt.Texts())
	}

	// Only running: no Done heading, and no empty line under it.
	api.mu.Lock()
	api.tasks = []heyaapi.Task{tasks[0]}
	api.mu.Unlock()
	h.a.state.RefreshTasks(context.Background())
	h.waitUntil(t, "只剩在跑的", func(s appstate.Snapshot) bool { return len(s.Tasks) == 1 && s.Tasks[0].ID == 31 })
	tt.Frame()
	if !hasLabel(tt, "进行中") || hasLabel(tt, "做完了") || hasLabel(tt, "没有其他任务") || hasLabel(tt, "没有任务") {
		t.Fatalf("one running task: %q", tt.Texts())
	}

	// Nothing open: Tasks says so, as before.
	api.mu.Lock()
	api.tasks = nil
	api.mu.Unlock()
	h.a.state.RefreshTasks(context.Background())
	h.waitUntil(t, "没有任务", func(s appstate.Snapshot) bool { return len(s.Tasks) == 0 })
	tt.Frame()
	mustLabel(t, tt, "没有任务")
}

// TestTaskQuietRedraw: the quiet time on a running row moves on without a
// new frame from the server.
func TestTaskQuietRedraw(t *testing.T) {
	task := heyaapi.Task{ID: 5, Title: "在跑", Status: "running", TurnAt: at(-29), Step: stepAt("等评审", -29)}
	h := newTestApp(t, &testAPI{}, true)
	now := testNow
	h.a.now = func() time.Time { return now }
	tt := ui.NewTester(func(c *ui.Context) { h.a.taskNavRow(c, task, false, false, false) }, 320, 80)
	tt.Frame()
	mustLabel(t, tt, "等评审")
	now = now.Add(2 * time.Minute)
	tt.Advance(2 * time.Minute)
	tt.Frame()
	mustLabel(t, tt, "31 分没新动作 · 等评审")
}

// TestTaskGroupsDirWait: a task waiting for its directory  is under way,
// in Running, and keeps 「等目录」 on its row; waiting is not going quiet.
func TestTaskGroupsDirWait(t *testing.T) {
	wait := &heyaapi.TaskDirWait{Dir: "/srv/code/heya", Since: at(-60), Holder: heyaapi.TaskDirHolder{Kind: "task", Task: 12, Title: "先来的"}}
	waiting := heyaapi.Task{ID: 13, Title: "排着的", Status: "idle", DisplayState: "working", CreatedAt: at(-90), DirWait: wait}
	resting := heyaapi.Task{ID: 14, Title: "做完的", Status: "idle", DisplayState: "done", CreatedAt: at(-90)}
	running, rest := splitRunning([]heyaapi.Task{resting, waiting})
	if len(running) != 1 || running[0].ID != 13 || len(rest) != 1 || rest[0].ID != 14 {
		t.Fatalf("running %v, rest %v", running, rest)
	}
	if look := taskLook(waiting, "working", false, false, testNow); look != (rowLook{}) {
		t.Fatalf("look = %+v, want the word and no stale", look)
	}
	h := newTestApp(t, &testAPI{}, true)
	tt := ui.NewTester(func(c *ui.Context) { h.a.taskNavRow(c, waiting, false, false, false) }, 320, 80)
	tt.Frame()
	mustLabel(t, tt, dirWaitWord())
}

func TestWaitingTaskRowUsesClockAndNoOwnerBadge(t *testing.T) {
	h := newTestApp(t, &testAPI{}, true)
	for _, display := range []string{"waiting", "done", "working"} {
		t.Run(display, func(t *testing.T) {
			task := heyaapi.Task{ID: 42, Title: "等待中", Status: "running", Column: "waiting", DisplayState: display, Asks: true, WaitReason: &heyaapi.WaitReason{Kind: "question"}}
			state, _, _, _, accent := taskNavStatus(task, false, false, false)
			look := taskLook(task, state, false, accent, testNow)
			tile, tileAccent, stale := taskNavTile(task, state, false, accent, look.stale)
			if got := taskTileGlyph(tile, tileAccent, stale); got != "elsewhere" {
				t.Errorf("tile = %q, want clock", got)
			}
			tt := ui.NewTester(func(c *ui.Context) { h.a.taskNavRow(c, task, false, false, false) }, 320, 80)
			tt.Frame()
			if hasLabel(tt, waitingWord(task)) || hasLabel(tt, taskWaitWord(task)) {
				t.Errorf("waiting row shows an owner badge: %q", tt.Texts())
			}
		})
	}
}

func TestTaskNavTilePrefersServerIcon(t *testing.T) {
	task := heyaapi.Task{Column: "waiting", Icon: "spinner"}
	state, accent, stale := taskNavTile(task, "done", false, true, true)
	if got := taskTileGlyph(state, accent, stale); got != "working" {
		t.Fatalf("tile = %q, want spinner", got)
	}
}

func TestWaitingTaskRowKeepsAskingLine(t *testing.T) {
	h := newTestApp(t, &testAPI{}, true)
	task := heyaapi.Task{ID: 43, Title: "等待中", Status: "running", Column: "waiting", ColumnReason: "asking",
		WaitingFor: &heyaapi.TaskWaitingFor{Title: "Heya 正在问它停在哪"}}
	tt := ui.NewTester(func(c *ui.Context) { h.a.taskNavRow(c, task, false, false, false) }, 420, 80)
	tt.Frame()
	mustLabel(t, tt, "Heya 正在问它停在哪")
}

func TestUnknownTaskIconFallsBackToColumn(t *testing.T) {
	for column, want := range map[string]string{"running": "working", "waiting": "waiting", "done": "done", "closed": "closed", "future": "unknown", "": "unknown"} {
		got, _, _ := taskNavTile(heyaapi.Task{Column: column, Icon: "future"}, "done", false, false, false)
		if got != want {
			t.Errorf("column %q: tile = %q, want %q", column, got, want)
		}
	}
	got, accent, _ := taskNavTile(heyaapi.Task{Column: "you", Icon: "future"}, "", false, false, false)
	if got != "waiting" || !accent {
		t.Errorf("you: tile = %q, accent = %t, want raised hand", got, accent)
	}
}

func TestRunningTaskRowShowsReportLabel(t *testing.T) {
	h := newTestApp(t, &testAPI{}, true)
	task := heyaapi.Task{ID: 42, Title: "Task", Status: "running", Column: "running"}
	tt := ui.NewTester(func(c *ui.Context) { h.a.taskNavRow(c, task, false, false, true) }, 420, 100)
	tt.Frame()
	mustLabel(t, tt, locales.TasksReport())
}

func TestNeedsCardRowKeepsHandAndBadge(t *testing.T) {
	h := newTestApp(t, &testAPI{}, true)
	id := int64(42)
	card := appstate.Card{PendingItem: heyaapi.PendingItem{Target: "question", ID: "question", Task: &id}}
	render := func(column string) *ui.Tester {
		task := heyaapi.Task{ID: id, Title: "Task", Column: column}
		if column == "you" {
			task.Activity = &heyaapi.TaskActivity{Kind: "you", Why: task.Title}
		}
		snapshot := appstate.Snapshot{Tasks: []heyaapi.Task{task}}
		tt := ui.NewTester(func(c *ui.Context) { h.a.cardRowNav(c, card, snapshot) }, 420, 100)
		tt.Frame()
		return tt
	}
	hand := render("you").Image().Pix
	for _, column := range []string{"running", "waiting"} {
		tt := render(column)
		if !bytes.Equal(tt.Image().Pix, hand) {
			t.Errorf("card for column %q differs from the card for column you", column)
		}
		mustLabel(t, tt, locales.HighlightsNeedsYou())
	}
}
