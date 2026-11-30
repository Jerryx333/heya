package main

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"

	"pal/apps/mac/internal/palapi"
)

func headerTask() palapi.Task {
	return palapi.Task{ID: 716, Title: "优化会话详情页的手机端流畅度", Status: "idle", DisplayState: "done", CreatedAt: at(-30), ReportedAt: at(-1),
		Plan: &palapi.TaskPlan{Done: 2, Total: 2, Steps: []palapi.PlanStep{{Text: "第一步", Done: true}, {Text: "第二步", Done: true}}}}
}

func TestIncompletePlanPresentation(t *testing.T) {
	task := headerTask()
	task.DisplayState, task.Incomplete = "waiting", true
	task.Plan.Done = 1
	word, _ := taskRowWord(task)
	if word == taskStatusWord("idle") || waitingWord(task) != word || taskAsks(task) || taskWaitAccent(task) {
		t.Fatalf("未完计划状态错误: %s / %s / %v", word, waitingWord(task), taskAsks(task))
	}
	waiting, done := splitIncomplete([]palapi.Task{task})
	if len(waiting) != 1 || len(done) != 0 {
		t.Fatal("未完计划进入已完成")
	}
	task.Decide = true
	if !taskAsks(task) || !taskWaitAccent(task) {
		t.Fatal("明确需要老板回答时未进入等你")
	}
}

//: the line under the title says what the task does now, from the server's
// activity: 做完了 / Heya 在做：步骤 / 后台在跑：什么 · 多久 / 在等 #子任务（它此刻）
// / 轮到你：几张卡或要你定 / 多久没动静 / 在等别的.
func TestTaskNowText(t *testing.T) {
	cases := []struct {
		activity *palapi.TaskActivity
		want     string
	}{
		{nil, ""},
		{&palapi.TaskActivity{Kind: "done"}, "做完了"},
		{&palapi.TaskActivity{Kind: "working", Step: "跑相关测试"}, "Heya 在做：跑相关测试"},
		{&palapi.TaskActivity{Kind: "working"}, "Heya 在做"},
		{&palapi.TaskActivity{Kind: "background", Label: "codex 复审", StartedAt: at(-3)}, "后台在跑：codex 复审 · 3 分钟"},
		{&palapi.TaskActivity{Kind: "child", ID: 909, Title: "上线验收", Step: "换新版"}, "在等 #909（正在：换新版）"},
		{&palapi.TaskActivity{Kind: "child", ID: 909, Title: "上线验收",
			Background: []palapi.TaskBackground{{Kind: "agent", Label: "codex 复审", StartedAt: at(-3)}}}, "在等 #909（后台在跑：codex 复审 · 3 分钟）"},
		{&palapi.TaskActivity{Kind: "child", ID: 909, Title: "上线验收"}, "在等 #909"},
		{&palapi.TaskActivity{Kind: "you", Reason: "card", Cards: 2}, "轮到你：2 张卡"},
		{&palapi.TaskActivity{Kind: "you", Reason: "decide", Decide: true}, "轮到你：要你定"},
		{&palapi.TaskActivity{Kind: "you", Reason: "do"}, "轮到你：要你做"},
		{&palapi.TaskActivity{Kind: "you", Reason: "error"}, "轮到你"},
		{&palapi.TaskActivity{Kind: "quiet", Minutes: 5}, "停下 5 分钟"},
		{&palapi.TaskActivity{Kind: "quiet", Minutes: 26}, "26 分钟没动静"},
		{&palapi.TaskActivity{Kind: "quiet", Minutes: 32, Stuck: true}, "卡住 32 分钟"},
		{&palapi.TaskActivity{Kind: "quiet", Minutes: 75, Stuck: true}, "卡住 1 小时 15 分"},
		{&palapi.TaskActivity{Kind: "waiting"}, "在等别的"},
	}
	for _, c := range cases {
		if got := taskNowText(palapi.Task{Activity: c.activity}, testNow); got != c.want {
			t.Errorf("%+v: %q, want %q", c.activity, got, c.want)
		}
	}
	if taskMoving(palapi.Task{Status: "running"}) || childMoving(palapi.TaskChild{Reason: "running"}) {
		t.Fatal("missing moving must not infer work from legacy fields")
	}
	//  review: moving is the server's own fact, not inferred from the line. A turn under way that also waits on
	// a card still moves; a line that says child does not, with no turn and nothing running.
	yes, no := true, false
	if !taskMoving(palapi.Task{Activity: &palapi.TaskActivity{Kind: "you", Reason: "card", Moving: &yes}}) ||
		taskMoving(palapi.Task{Activity: &palapi.TaskActivity{Kind: "child", Moving: &no}}) ||
		!taskMoving(palapi.Task{Activity: &palapi.TaskActivity{Kind: "child", Moving: &yes}}) {
		t.Fatal("taskMoving reads the server's moving")
	}
	if !childMoving(palapi.TaskChild{Reason: "done", Moving: &yes}) || childMoving(palapi.TaskChild{Reason: "running", Moving: &no}) {
		t.Fatal("childMoving reads the server's moving")
	}
}

//: the now line is drawn under the title while the top is open, and goes
// with the rest of the top when it is folded.
func TestTaskHeaderNowLine(t *testing.T) {
	task := headerTask()
	task.DisplayState = "done"
	task.Activity = &palapi.TaskActivity{Kind: "background", Label: "codex 复审", StartedAt: at(-3)}
	h := newTestApp(t, &testAPI{tasks: []palapi.Task{task}, task: palapi.TaskDetail{Task: task}}, true)
	h.waitReady(t)
	tt := openHeaderTask(t, h)
	for _, label := range []string{"现在", "后台在跑：codex 复审 · 3 分钟"} {
		mustLabel(t, tt, label)
	}
	if shot := os.Getenv("HEYA_SHOT"); shot != "" {
		saveShot(t, tt, filepath.Join(shot, "task-now.png"))
	}
	mustClick(t, tt, "收起任务顶部")
	tt.Frame()
	if hasText(tt, "后台在跑：codex 复审 · 3 分钟") {
		t.Fatalf("the folded top keeps the now line: %q", tt.Texts())
	}
}

func TestNativeTaskHasNoTerminalButton(t *testing.T) {
	task := headerTask()
	task.Kind = "native-api"
	h := newTestApp(t, &testAPI{tasks: []palapi.Task{task}, task: palapi.TaskDetail{Task: task}}, true)
	h.waitReady(t)
	h.a.taskPage.ShowTerminal = true
	tt := openHeaderTask(t, h)
	mustClick(t, tt, "任务操作")
	tt.Frame()
	if hasText(tt, "在终端打开") {
		t.Fatal("原生接口任务不应显示终端按钮")
	}
	mustLabel(t, tt, "关闭任务")
}

func openHeaderTask(t *testing.T, h *testApp) *ui.Tester {
	t.Helper()
	h.a.selectTask(716)
	h.a.state.OpenTask(context.Background(), 716)
	tt := ui.NewTester(h.a.mainView, 1280, 860)
	deadline := time.Now().Add(3 * time.Second)
	for tt.Frame(); !hasText(tt, "计划") && time.Now().Before(deadline); tt.Frame() {
		time.Sleep(20 * time.Millisecond)
	}
	return tt
}

//: the chevron folds the whole top to the title line and back, the
// same on every task and after a restart.
func TestTaskHeaderFolds(t *testing.T) {
	task := headerTask()
	h := newTestApp(t, &testAPI{tasks: []palapi.Task{task}, task: palapi.TaskDetail{Task: task}}, true)
	h.waitReady(t)
	tt := openHeaderTask(t, h)
	if hasText(tt, "第二步") || !hasText(tt, "计划") || !hasText(tt, "做完了 · #716 · 1 分钟前") {
		t.Fatalf("open at first, its plan folded: %q", tt.Texts())
	}
	shot := os.Getenv("HEYA_SHOT")
	if shot != "" {
		saveShot(t, tt, filepath.Join(shot, "task-header-open.png"))
	}
	mustClick(t, tt, "收起任务顶部")
	tt.Frame()
	if hasText(tt, "第二步") || hasText(tt, "计划") || hasText(tt, "做完了 · #716 · 1 分钟前") {
		t.Fatalf("folded still shows the plan or state line: %q", tt.Texts())
	}
	mustLabel(t, tt, task.Title)
	mustLabel(t, tt, "任务操作")
	if shot != "" {
		saveShot(t, tt, filepath.Join(shot, "task-header-folded.png"))
	}
	again := newTestApp(t, &testAPI{}, true)
	again.a.taskPageFile = h.a.taskPageFile
	again.a.loadTaskPage()
	if !again.a.taskPage.HeaderFolded {
		t.Fatal("the fold is not kept")
	}
	mustClick(t, tt, "展开任务顶部")
	tt.Frame()
	if !hasText(tt, "计划") {
		t.Fatal("shown again")
	}
	if _, err := os.Stat(h.a.taskPageFile); !os.IsNotExist(err) {
		t.Fatalf("the default leaves no file: %v", err)
	}
}

//: Open in Terminal is hidden at first;
// Settings → 通用 → 任务页 shows it, and it stays shown.
func TestSettingsShowsTaskTerminal(t *testing.T) {
	task := headerTask()
	h := newTestApp(t, &testAPI{tasks: []palapi.Task{task}, task: palapi.TaskDetail{Task: task}}, true)
	h.waitReady(t)
	tt := openHeaderTask(t, h)
	if hasLabel(tt, "在终端打开") {
		t.Fatal("Terminal shows by default")
	}
	mustLabel(t, tt, "任务操作")
	st := ui.NewTester(h.a.settingsView, 900, 1200) // tall: 任务页 is the tab's last section
	h.a.settingsTab = tabAppearance
	h.a.selectSettings()
	st.Frame()
	mustLabel(t, st, "显示「在终端打开」按钮")
	mustClick(t, st, "显示「在终端打开」")
	st.Frame()
	if !h.a.taskPage.ShowTerminal {
		t.Fatal("the switch did not show it")
	}
	tt.Frame()
	mustClick(t, tt, "任务操作") // Terminal is in the ⋯
	tt.Frame()
	mustLabel(t, tt, "在终端打开")
	again := newTestApp(t, &testAPI{}, true)
	again.a.taskPageFile = h.a.taskPageFile
	again.a.loadTaskPage()
	if !again.a.taskPage.ShowTerminal {
		t.Fatal("shown is not kept")
	}
	mustClick(t, st, "显示「在终端打开」")
	st.Frame()
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		time.Sleep(300 * time.Millisecond) // the switch's slide
		st.Frame()
		saveShot(t, st, filepath.Join(dir, "settings-task-page.png"))
	}
	tt.Frame()
	if hasLabel(tt, "在终端打开") {
		t.Fatal("switched off, Terminal still on the page")
	}
}
