package main

import (
	"bytes"
	"context"
	"fmt"
	"image"
	imagepng "image/png"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
)

func TestTaskTileState(t *testing.T) {
	for _, tc := range []struct {
		status          string
		waiting, unread bool
		state           string
		accent          bool
	}{
		{"running", false, false, "working", false},
		{"running", true, false, "waiting", true},
		{"idle", false, true, "done", true},
		{"idle", false, false, "done", false},
		{"idle", true, true, "waiting", true},
		{"closing", false, false, "working", false},
		{"stopping", false, false, "working", false},
		{"closed", true, true, "done", false},
		{"stopped", true, true, "done", false},
		{"waiting", false, false, "waiting", true},
		{"blocked", false, false, "waiting", true},
		{"error", true, false, "error", true},
		{"failed", false, false, "error", true},
		{"future-state", false, false, "unknown", false},
	} {
		t.Run(tc.status+"/"+tc.state, func(t *testing.T) {
			state, accent := taskTileState(tc.status, tc.waiting, tc.unread)
			if state != tc.state || accent != tc.accent {
				t.Fatalf("got %s/%v, want %s/%v", state, accent, tc.state, tc.accent)
			}
		})
	}
}

// 在等别的 is a clock, not the hand: the hand is the owner's turn only.
func TestTaskTileGlyphWaiting(t *testing.T) {
	for _, tc := range []struct {
		state         string
		accent, stale bool
		want          string
	}{
		{"waiting", false, false, "elsewhere"},
		{"waiting", true, false, "status"},
		{"waiting", false, true, "stale"},
		{"working", false, false, "working"},
		{"done", false, false, "done"},
		{"done", true, false, "status"},
		{"error", true, false, "status"},
	} {
		if got := taskTileGlyph(tc.state, tc.accent, tc.stale); got != tc.want {
			t.Errorf("%s accent=%v stale=%v: got %s, want %s", tc.state, tc.accent, tc.stale, got, tc.want)
		}
	}
}

// Exercise the actual sidebar and click path, with a screenshot from fake data.
func TestTaskTilesList(t *testing.T) {
	tasks := []heyaapi.Task{
		{ID: 5, Title: "整理任务列表", Status: "running", Dir: "heya", CreatedAt: at(-5)},
		{ID: 4, Title: "核对测试结果", Status: "idle", LatestReport: "report-4", Unseen: true, Dir: "heya", CreatedAt: at(-15)},
		{ID: 3, Title: "归档工作记录", Status: "idle", Dir: "notes", CreatedAt: at(-30)},
		{ID: 2, Title: "等待命令审批", Status: "running", Dir: "tools", CreatedAt: at(-40)},
		{ID: 1, Title: "已关闭的任务", Status: "closed", Dir: "archive", CreatedAt: at(-60)},
	}
	item := approvalItem()
	id := int64(2)
	item.Approval.Task = &id
	api := &testAPI{tasks: tasks, task: heyaapi.TaskDetail{Task: tasks[2]}, pending: []heyaapi.PendingItem{item}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.a.state.OpenTask(context.Background(), 3) // previously read idle
	h.a.state.CloseTaskView()
	h.a.sessionsClosed = true
	h.a.navFolds[foldClosed] = false
	tt := ui.NewTester(h.a.mainView, 1120, 900)
	tt.Frame()
	for _, label := range []string{"新回报", "做完了", "进行中", "已关闭", tasks[0].Title, tasks[3].Title} {
		mustLabel(t, tt, label)
	}
	chip, ok := tt.Find("新回报")
	if !ok || chip.W >= 120 {
		t.Fatalf("state chip stretched instead of matching Sessions: %+v", chip)
	}
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		saveShot(t, tt, filepath.Join(dir, "task-tiles.png"))
	}
	api.mu.Lock()
	api.task = heyaapi.TaskDetail{Task: tasks[1]}
	api.mu.Unlock()
	mustClick(t, tt, tasks[1].Title)
	if h.a.sel != taskSel(4) || h.a.state.Snapshot().TaskUnread[4] {
		t.Fatal("opening an idle task did not clear its unread report")
	}
	tt.Frame()
	h.a.selectNew()
	tt.Frame()
	if tt.HasText("新回报") {
		t.Fatal("read task still says New")
	}
}

// Tasks keep one list, newest first, each row naming its directory at its
// foot, with no heading over each directory.
func TestTaskRowsShowTheirDirectory(t *testing.T) {
	api := &testAPI{tasks: []heyaapi.Task{
		{ID: 3, Title: "看收藏", Status: "running", CreatedAt: at(-1), Dir: "/Users/alice/tasks"},
		{ID: 2, Title: "任务状态图标", Status: "running", CreatedAt: at(-4), Dir: "/Users/alice/heya"},
		{ID: 1, Title: "贴图", Status: "idle", CreatedAt: at(-60), Dir: "/Users/alice/tasks"},
	}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	tt := h.main(t)
	count := map[string]int{}
	for _, text := range tt.Texts() {
		count[text]++
	}
	if count["tasks"] != 2 || count["heya"] != 1 {
		t.Errorf("每行该各有自己的目录：tasks %d 次、heya %d 次；%q", count["tasks"], count["heya"], tt.Texts())
	}
	var got []string
	for _, sel := range h.a.navOrder(h.a.state.Snapshot()) {
		if strings.HasPrefix(sel, "task:") {
			got = append(got, sel)
		}
	}
	if want := []string{taskSel(3), taskSel(2), taskSel(1)}; !reflect.DeepEqual(got, want) {
		t.Errorf("任务顺序 %q，想要 %q", got, want)
	}
}

// The presentation state can report an error even after the lifecycle closed.
func TestTaskDisplayStateOverridesLifecycle(t *testing.T) {
	h := newTestApp(t, &testAPI{}, false)
	for _, tc := range []struct {
		task  heyaapi.Task
		label string
	}{
		{heyaapi.Task{ID: 1, Title: "失败任务", Status: "closed", DisplayState: "error"}, "出错"},
		{heyaapi.Task{ID: 2, Title: "暂停任务", Status: "idle", DisplayState: "waiting"}, "需要你"},
	} {
		tt := ui.NewTester(func(c *ui.Context) { h.a.taskRowNav(c, tc.task, false, false) }, 320, 100)
		mustLabel(t, tt, tc.label)
	}
}

// Done tasks already read and started over a day ago fold into Tasks' own
// Earlier, out of Up and Down until it opens.
func TestOldDoneTasksFoldIntoEarlier(t *testing.T) {
	api := &testAPI{tasks: []heyaapi.Task{
		{ID: 4, Title: "刚做完", Status: "idle", CreatedAt: at(-60), Dir: "heya"},
		{ID: 3, Title: "旧的没看", Status: "idle", LatestReport: "r3", Unseen: true, CreatedAt: at(-60 * 30), Dir: "heya"},
		{ID: 2, Title: "旧的还在跑", Status: "running", CreatedAt: at(-60 * 30), Dir: "heya"},
		{ID: 1, Title: "旧的看过", Status: "idle", CreatedAt: at(-60 * 48), Dir: "tasks"},
		{ID: 5, Title: "旧任务刚回报", Status: "idle", LatestReport: "r5", CreatedAt: at(-60 * 48), ReportedAt: at(-30), Dir: "tasks"},
	}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.a.sessionsClosed = true
	tt := h.main(t)
	mustLabel(t, tt, "更早 · 1")
	if tt.HasText("旧的看过") {
		t.Fatal("old read done task shown before Earlier opens")
	}
	for _, title := range []string{"刚做完", "旧的没看", "旧的还在跑", "旧任务刚回报", "30 分钟前"} {
		mustLabel(t, tt, title)
	}
	if slices.Contains(h.a.navOrder(h.a.state.Snapshot()), taskSel(1)) {
		t.Fatal("folded task is in Up and Down")
	}
	mustClick(t, tt, "更早 · 1")
	tt.Frame()
	mustLabel(t, tt, "旧的看过")
	if !slices.Contains(h.a.navOrder(h.a.state.Snapshot()), taskSel(1)) {
		t.Fatal("opened Earlier is not in Up and Down")
	}
	h.a.tasksEarlierOpen = false
	h.a.selectTask(1)
	tt.Frame()
	if !tt.HasText("旧的看过") {
		t.Fatal("the chosen task folded away")
	}
}

func TestTaskBackgroundLines(t *testing.T) {
	if title, lines := taskBackgroundLines(heyaapi.Task{Status: "idle"}, testNow); title != "" || lines != nil {
		t.Errorf("none: %q %v", title, lines)
	}
	// A server before  gives no kind: all it lists are commands.
	task := heyaapi.Task{Status: "idle", Background: []heyaapi.TaskBackground{
		{Kind: "agent", Label: "研究员1：Mika 源码与实现", StartedAt: at(-42)},
		{Label: "xcodebuild", StartedAt: at(-31)},
		{Kind: "command", Label: "tsc", StartedAt: at(-9)}}}
	title, lines := taskBackgroundLines(task, testNow)
	want := []backgroundLine{{"子代理", "研究员1：Mika 源码与实现", "42 分"}, {"命令", "xcodebuild", "31 分"}, {"命令", "tsc", "9 分"}}
	if title != "● 后台在跑 3 个" || !slices.Equal(lines, want) {
		t.Errorf("got %q %q", title, lines)
	}
	if got, want := taskBackgroundSummary(task), "后台在跑：子代理 1 个、命令 2 个"; got != want {
		t.Errorf("summary %q want %q", got, want)
	}
	// A server it left up reads as one.
	if _, lines := taskBackgroundLines(heyaapi.Task{Background: []heyaapi.TaskBackground{{Kind: "command", Label: "dev", StartedAt: at(-61), Service: true}}}, testNow); !slices.Equal(lines, []backgroundLine{{"服务", "dev", "1 小时 1 分"}}) {
		t.Errorf("service line %q", lines)
	}
	// The pane redraws when the soonest of them reads a different time.
	if got := backgroundNext(task, testNow); got != time.Minute {
		t.Errorf("next redraw in %v, not a minute", got)
	}
	task.Background = append(task.Background, heyaapi.TaskBackground{Kind: "agent", Label: "研究员2", StartedAt: testNow.Add(-20 * time.Second).UnixMilli()})
	if got := backgroundNext(task, testNow); got != time.Second {
		t.Errorf("next redraw in %v, not a second", got)
	}
	if got := backgroundNext(heyaapi.Task{}, testNow); got != 0 {
		t.Errorf("nothing runs, yet a redraw in %v", got)
	}
	// Past six lines, the oldest five and how many more.
	var many heyaapi.Task
	for i := range 8 {
		many.Background = append(many.Background, heyaapi.TaskBackground{Kind: "agent", Label: fmt.Sprintf("研究员%d", i+1), StartedAt: at(i - 60)})
	}
	title, lines = taskBackgroundLines(many, testNow)
	if title != "● 后台在跑 8 个" || len(lines) != 6 || lines[4].label != "研究员5" || lines[5] != (backgroundLine{label: "还有 3 个"}) {
		t.Errorf("many: %q %q", title, lines)
	}
	if got := taskBackgroundSummary(many); got != "后台在跑：子代理 8 个" {
		t.Errorf("summary of agents only %q", got)
	}
}

// An idle task that left a build running, or agents researching, is under way:
// the spinner, and its line says what runs, in the list and in its detail; a
// new report or an error still wins. One
// that runs nothing has no word at all, its group and filled check say Done.
func TestTaskIdleWithBackgroundRunning(t *testing.T) {
	running := []heyaapi.TaskBackground{{Label: "heya-aiw", StartedAt: at(-5)}}
	agents := []heyaapi.TaskBackground{{Kind: "agent", Label: "研究员1：DataFlow 架构与论文", StartedAt: at(-12)}, {Kind: "agent", Label: "研究员2：OmniEdu 论文与模型", StartedAt: at(-12)}}
	h := newTestApp(t, &testAPI{}, true)
	for _, tc := range []struct {
		name     string
		task     heyaapi.Task
		unread   bool
		want     string // what the row says under the title; "" for nothing
		tip      string
		underway bool
	}{
		{"background", heyaapi.Task{ID: 1, Title: "后台在跑", Status: "idle", DisplayState: "done", Background: running}, false, "后台在跑：命令 1 个", "", true},
		{"agents", heyaapi.Task{ID: 5, Title: "调研", Status: "idle", DisplayState: "done", Background: agents}, false, "后台在跑：子代理 2 个", "", true},
		{"none", heyaapi.Task{ID: 2, Title: "没留后台", Status: "idle", DisplayState: "done"}, false, "", "", false},
		// A dev server it left up is no work under way, a server and a build is.
		{"service", heyaapi.Task{ID: 6, Title: "起了服务", Status: "idle", DisplayState: "done", Background: []heyaapi.TaskBackground{{Kind: "command", Label: "在 8090 端口重新启动开发服务", StartedAt: at(-243), Service: true}}}, false, "", "后台在跑：服务 1 个", false},
		{"service and build", heyaapi.Task{ID: 7, Title: "边跑服务边构建", Status: "idle", DisplayState: "done", Background: append([]heyaapi.TaskBackground{{Kind: "command", Label: "dev", StartedAt: at(-90), Service: true}}, running...)}, false, "后台在跑：命令 1 个、服务 1 个", "", true},
		{"unread", heyaapi.Task{ID: 3, Title: "新的一份回报", Status: "idle", DisplayState: "done", Background: running}, true, "新回报", "", false},
		{"error", heyaapi.Task{ID: 4, Title: "出错了", Status: "idle", DisplayState: "error", Background: agents}, false, "出错", "", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := taskUnderway(tc.task); got != tc.underway && !tc.unread {
				t.Fatalf("%s: under way %v, want %v", tc.name, got, tc.underway)
			}
			tt := ui.NewTester(func(c *ui.Context) { h.a.taskNavRow(c, tc.task, false, tc.unread, false) }, 320, 80)
			tt.Frame()
			// The row carries the number reports name it by.
			mustLabel(t, tt, fmt.Sprintf("#%d", tc.task.ID))
			// "Running" too: the row's still-running word is not in the catalog yet (ui_tasks.go).
			for _, word := range []string{"做完了", "进行中", "Running"} {
				if hasLabel(tt, word) {
					t.Fatalf("%s still says %s: %q", tc.name, word, tt.Texts())
				}
			}
			target := tc.task.Title
			if tc.want != "" {
				mustLabel(t, tt, tc.want)
				target = tc.want
			} else if got := tt.Texts(); len(got) != 3 {
				// The number, the title, the time: no word under them.
				t.Fatalf("%s: the row says more than its title: %q", tc.name, got)
			}
			// Resting on the row says what runs  when the row does not.
			r, _ := tt.Find(target)
			tt.Move(r.X+r.W/2, r.Y+r.H/2)
			tt.Advance(time.Second)
			tt.Frame()
			if tc.tip == "" {
				// Nothing to add: no tooltip echoing what the row says.
				if n := slices.Index(tt.Texts(), target); n < 0 || slices.Contains(tt.Texts()[n+1:], target) {
					t.Fatalf("%s: a tooltip repeats %q: %q", tc.name, target, tt.Texts())
				}
				return
			}
			mustLabel(t, tt, tc.tip)
		})
	}
}

func TestTaskDetailIdleWithBackgroundRunning(t *testing.T) {
	task := heyaapi.Task{ID: 3, Title: "后台在跑", Status: "idle", DisplayState: "done", CreatedAt: at(-30),
		Background: []heyaapi.TaskBackground{{Kind: "agent", Label: "研究员1：Mika 源码与实现", StartedAt: at(-12)}, {Kind: "command", Label: "heya-aiw", StartedAt: at(-5)}}}
	api := &testAPI{tasks: []heyaapi.Task{task}, task: heyaapi.TaskDetail{Task: task}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.a.selectTask(3)
	h.a.state.OpenTask(context.Background(), 3)
	tt := ui.NewTester(h.a.mainView, 1120, 900)
	tt.Frame()
	if !tt.HasText("进行中 · #3 · 30 分钟前") {
		t.Fatalf("idle task with background work does not read Running: %q", tt.Texts())
	}
	// One line each: which kind, what for, how long; never what the agent was told.
	for _, label := range []string{"● 后台在跑 2 个", "子代理", "研究员1：Mika 源码与实现", "12 分", "命令", "heya-aiw", "5 分"} {
		mustLabel(t, tt, label)
	}
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		saveShot(t, tt, filepath.Join(dir, "task-background-running.png"))
	}
	// The agent ends: its line goes, and with the command gone too the task reads done.
	api.mu.Lock()
	api.task.Task.Background = task.Background[1:]
	api.mu.Unlock()
	h.a.state.RefreshTask(context.Background(), 3)
	tt.Frame()
	// Exact labels: the list's row, not reread here, still sums up both.
	if hasLabel(tt, "研究员1：Mika 源码与实现") || hasLabel(tt, "子代理") {
		t.Fatal("the agent that ended is still listed")
	}
	mustLabel(t, tt, "● 后台在跑 1 个")
	api.mu.Lock()
	api.task.Task.Background = nil
	api.mu.Unlock()
	h.a.state.RefreshTask(context.Background(), 3)
	tt.Frame()
	if tt.HasText("● 后台在跑 1 个") || tt.HasText("heya-aiw") || !tt.HasText("做完了 · #3 · 30 分钟前") {
		t.Fatalf("nothing runs but the detail reads %q", tt.Texts())
	}
}

// TestSplitTasksKept: the list the state hands again parts without a copy;
// a new list parts afresh, and an append to an answer leaves the kept one.
func TestSplitTasksKept(t *testing.T) {
	a := &App{}
	tasks := []heyaapi.Task{{ID: 1, Status: "closed"}, {ID: 3, Status: "running"}, {ID: 2, Status: "stopped"}, {ID: 4, Status: "idle"}}
	active, closed := a.splitTasks(tasks)
	ids := func(tasks []heyaapi.Task) (ids []int64) {
		for _, task := range tasks {
			ids = append(ids, task.ID)
		}
		return ids
	}
	if !slices.Equal(ids(active), []int64{4, 3}) || !slices.Equal(ids(closed), []int64{2, 1}) {
		t.Fatalf("active %v closed %v", ids(active), ids(closed))
	}
	if allocs := testing.AllocsPerRun(10, func() { a.splitTasks(tasks) }); allocs != 0 {
		t.Errorf("the same list allocated %v times", allocs)
	}
	_ = append(active, heyaapi.Task{ID: 99})
	if again, _ := a.splitTasks(tasks); !slices.Equal(ids(again), []int64{4, 3}) {
		t.Errorf("an append changed the kept answer: %v", ids(again))
	}
	next := slices.Clone(tasks)
	next[1].Status = "closed"
	if active, closed := a.splitTasks(next); !slices.Equal(ids(active), []int64{4}) || len(closed) != 3 {
		t.Errorf("a new list kept the old answer: active %v closed %v", ids(active), ids(closed))
	}
}

// TestTasksListByLastMove: Tasks, Closed and Needs you's reports each list the
// task that moved last first, by the time its row shows; the number only
// breaks a tie.
func TestTasksListByLastMove(t *testing.T) {
	api := &testAPI{tasks: []heyaapi.Task{
		{ID: 131, Title: "刚派出", Status: "running", CreatedAt: at(-1), Dir: "tasks"},
		{ID: 130, Title: "刚回报", Status: "idle", LatestReport: "r130", Unseen: true, CreatedAt: at(-60 * 12), ReportedAt: at(-2), Dir: "tasks"},
		{ID: 127, Title: "昨晚回报", Status: "idle", LatestReport: "r127", Unseen: true, CreatedAt: at(-60 * 16), ReportedAt: at(-60 * 10), Dir: "tasks"},
		{ID: 123, Title: "看过了", Status: "idle", LatestReport: "r123", CreatedAt: at(-60 * 16), ReportedAt: at(-60 * 12), Dir: "tasks"},
		{ID: 97, Title: "老任务新回报", Status: "idle", LatestReport: "r97", Unseen: true, CreatedAt: at(-60 * 22), ReportedAt: at(-60 * 9), Dir: "tasks"},
		{ID: 126, Title: "早关的", Status: "closed", CreatedAt: at(-60 * 16), ReportedAt: at(-60 * 15), Dir: "tasks"},
		{ID: 121, Title: "晚关的", Status: "closed", CreatedAt: at(-60 * 17), ReportedAt: at(-60 * 14), Dir: "tasks"},
		{ID: 120, Title: "同时关的", Status: "closed", CreatedAt: at(-60 * 17), ReportedAt: at(-60 * 14), Dir: "tasks"},
	}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	s := h.a.state.Snapshot()
	ids := func(tasks []heyaapi.Task) (ids []int64) {
		for _, task := range tasks {
			ids = append(ids, task.ID)
		}
		return ids
	}
	active, closed := h.a.splitTasks(s.Tasks)
	if !slices.Equal(ids(active), []int64{131, 130, 97, 127, 123}) || !slices.Equal(ids(closed), []int64{121, 120, 126}) {
		t.Fatalf("active %v closed %v", ids(active), ids(closed))
	}
	if got := h.a.needsOrder(s); !slices.Equal(got, []string{reportSel(130), reportSel(97), reportSel(127)}) {
		t.Fatalf("needs = %q", got)
	}
}

// TestTurnTimes reads each turn's time from the timeline: from its
// earliest words, never before the report ahead of it.
func TestTurnTimes(t *testing.T) {
	sec := func(s int) int64 { return at(0) + int64(s)*1000 }
	timeline := []heyaapi.TaskTimelineEntry{
		{Kind: "heya", At: sec(0), Status: "answered"},
		{Kind: "report", At: sec(11)},
		{Kind: "review", At: sec(20)},
		// Sent while the turn ahead ran: it waits until that report.
		{Kind: "owner", At: sec(30), Status: "answered"},
		{Kind: "owner", At: sec(35), Status: "answered"},
		{Kind: "report", At: sec(40)},
		{Kind: "owner", At: sec(38), Status: "answered"},
		{Kind: "report", At: sec(100)},
		// A report no words started has no time.
		{Kind: "report", At: sec(120)},
		{Kind: "owner", At: sec(125), Status: "interrupted"},
		{Kind: "owner", At: sec(110), Status: "sent"},
	}
	took, current := turnTimes(timeline)
	want := map[int]int64{1: 11_000, 5: 10_000, 7: 60_000}
	if !reflect.DeepEqual(took, want) {
		t.Errorf("每轮用时 = %v，要 %v", took, want)
	}
	if current != sec(120) {
		t.Errorf("这一轮从 %d 开始，要 %d（上一条回报）", current, sec(120))
	}
	if _, none := turnTimes(timeline[:2]); none != 0 {
		t.Errorf("没有在做的一轮却有开始时间：%d", none)
	}
}

// TestTaskDetailShowsTurnTimes puts how long each turn took over its report
// and how long the running one has run in the step line.
func TestTaskDetailShowsTurnTimes(t *testing.T) {
	sec := func(s int) int64 { return at(0) + int64(s)*1000 }
	task := heyaapi.Task{ID: 7, Title: "整理本周提交", Status: "running", CreatedAt: at(-30)}
	detail := task
	detail.Step = &heyaapi.TaskStep{Summary: "在数第五个仓库", At: sec(-1)}
	api := &testAPI{tasks: []heyaapi.Task{task}, task: heyaapi.TaskDetail{Task: detail, Timeline: []heyaapi.TaskTimelineEntry{
		{Kind: "owner", At: sec(-80), Text: "hi", Status: "answered"},
		{Kind: "report", At: sec(-69), Text: "嘿，有什么要帮忙的？"},
		{Kind: "owner", At: sec(-6), Text: "五个仓库都统计一遍", Status: "sent"},
	}}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	tt := h.main(t)
	mustClick(t, tt, "整理本周提交")
	h.waitUntil(t, "读到任务详情", func(s appstate.Snapshot) bool { return s.Task != nil })
	tt.Frame()
	for _, text := range []string{"用时 11 秒", "还在做（已 6 秒） · 最近：在数第五个仓库"} {
		if !tt.HasText(text) {
			t.Errorf("没显示「%s」：%q", text, tt.Texts())
		}
	}
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		saveShot(t, tt, filepath.Join(dir, "task-turn-times.png"))
	}
}

// A task heya moved to another Mac says which, in the list and in the detail.
func TestTaskOnAnotherMac(t *testing.T) {
	task := heyaapi.Task{ID: 7, Title: "调研 Mika", Status: "running", Dir: "tasks", Machine: "mac-b", CreatedAt: at(-3)}
	here := heyaapi.Task{ID: 6, Title: "本机的任务", Status: "running", Dir: "heya", CreatedAt: at(-5)}
	api := &testAPI{tasks: []heyaapi.Task{task, here}, task: heyaapi.TaskDetail{Task: task}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	tt := ui.NewTester(h.a.mainView, 1120, 900)
	tt.Frame()
	// In the list it is in the row's faint watermark, by the directory.
	mustLabel(t, tt, "mac-b")
	if n := strings.Count(strings.Join(tt.Texts(), "\n"), "mac-b"); n != 1 {
		t.Fatalf("the task here is marked too: %d", n)
	}
	h.a.selectTask(7)
	h.a.state.OpenTask(context.Background(), 7)
	tt.Frame()
	if n := strings.Count(strings.Join(tt.Texts(), "\n"), "在 mac-b"); n != 1 {
		t.Fatalf("the detail does not name the Mac: %q", tt.Texts())
	}
}

// TestReportImagesKeepTheirShape: a report's pictures are screenshots to read
//: each whole at one height, side by side from the
// left edge of its words, not small squares in the middle of half the row.
func TestReportImagesKeepTheirShape(t *testing.T) {
	var tall, wide bytes.Buffer
	if err := imagepng.Encode(&tall, image.NewRGBA(image.Rect(0, 0, 300, 600))); err != nil {
		t.Fatal(err)
	}
	if err := imagepng.Encode(&wide, image.NewRGBA(image.Rect(0, 0, 800, 400))); err != nil { // under the box, kept whole
		t.Fatal(err)
	}
	task := heyaapi.Task{ID: 4, Title: "状态样式", Status: "idle", DisplayState: "done", CreatedAt: at(-30)}
	api := &testAPI{tasks: []heyaapi.Task{task}, downloads: map[string][]byte{"a": tall.Bytes(), "b": wide.Bytes()},
		task: heyaapi.TaskDetail{Task: task, Timeline: []heyaapi.TaskTimelineEntry{{Kind: "report", At: at(-1), Text: "改好了，浅色和夜间都截了。",
			Attachments: []heyaapi.Attachment{{ID: "a", Mime: "image/png"}, {ID: "b", Mime: "image/png"}}}}}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.a.selectTask(4)
	h.a.state.OpenTask(context.Background(), 4)
	tt := ui.NewTester(h.a.mainView, 1120, 900)
	deadline := time.Now().Add(3 * time.Second)
	thumb := func(id string) *ui.Bitmap {
		if image := h.a.attachmentThumbs[thumbKey(id, reportImageBox)]; image != nil {
			return image.bitmap
		}
		return nil
	}
	for tt.Frame(); (thumb("a") == nil || thumb("b") == nil) && time.Now().Before(deadline); tt.Frame() {
		time.Sleep(20 * time.Millisecond)
	}
	// Pixels for a Retina screen.
	if w, h := thumb("b").Size(); w != 800 || h != 400 {
		t.Errorf("回报的图只留了 %d×%d，原图 800×400", w, h)
	}
	tt.Frame()
	words, ok1 := tt.Find("改好了，浅色和夜间都截了。")
	first, ok2 := tt.Find("查看图片 1")
	second, ok3 := tt.Find("查看图片 2")
	if !ok1 || !ok2 || !ok3 {
		t.Fatalf("回报的字或图没画出来：%q", tt.Texts())
	}
	near := func(a, b float32) bool { return a-b < 0.5 && b-a < 0.5 }
	if !near(first.H, reportImageHeight) || !near(second.H, reportImageHeight) || !near(first.W, reportImageHeight/2) || !near(second.W, reportImageHeight*2) {
		t.Errorf("图没按原比例、同一高度：%v %v", first, second)
	}
	if first.X > words.X+1 || second.X-(first.X+first.W) > 12 || second.Y != first.Y {
		t.Errorf("图没从字的左边起、并排挨着：字 %v 图 %v %v", words, first, second)
	}
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		saveShot(t, tt, filepath.Join(dir, "task-report-images.png"))
	}
}

func TestTaskBackgroundActivitySummary(t *testing.T) {
	now := time.UnixMilli(10_000_000)
	active := now.Add(-time.Minute).UnixMilli()
	task := heyaapi.Task{Status: "idle", Background: []heyaapi.TaskBackground{{Kind: "command", Label: "build", StartedAt: 1, ActiveAt: &active}}}
	for _, tc := range []struct {
		minutes int
		want    string
	}{
		{1, "后台在跑：命令 1 个 · 刚有动静"},
		{6, "后台在跑：命令 1 个 · 6 分钟没动静"},
		{61, "后台在跑：命令 1 个 · 1 小时没动静"},
	} {
		active = now.Add(-time.Duration(tc.minutes) * time.Minute).UnixMilli()
		if got := taskBackgroundSummary(task, now); got != tc.want {
			t.Fatalf("got %q, want %q", got, tc.want)
		}
		if got := taskUnderwayLine(task, now); got != tc.want {
			t.Fatalf("row got %q, want %q", got, tc.want)
		}
	}
	older := now.Add(-2 * time.Hour).UnixMilli()
	task.Background = append(task.Background, heyaapi.TaskBackground{Kind: "command", Label: "older", ActiveAt: &older})
	active = now.Add(-time.Minute).UnixMilli()
	if got := taskBackgroundSummary(task, now); got != "后台在跑：命令 2 个 · 刚有动静" {
		t.Fatal(got)
	}
	task.Background = task.Background[:1]
	task.Background[0].ActiveAt = nil
	if got := taskBackgroundSummary(task, now); got != "后台在跑：命令 1 个" {
		t.Fatal(got)
	}
}
