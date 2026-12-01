package main

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
)

//: the plan, 「问你」 and pictures with an answer come through the API as the server sends them.
func TestTaskPlanAsksAndAnswerPictures(t *testing.T) {
	var task heyaapi.Task
	if err := json.Unmarshal([]byte(`{"id":7,"status":"idle","decide":true,"asks":true,"plan":{"done":2,"total":5,"steps":[{"text":"读规格","done":true}]},"then":[{"id":3,"title":"接力上线"}]}`), &task); err != nil {
		t.Fatal(err)
	}
	if task.Plan == nil || planFraction(task.Plan) != "2/5" || len(task.Plan.Steps) != 1 || !task.Plan.Steps[0].Done {
		t.Fatalf("plan = %+v", task.Plan)
	}
	if len(task.Then) != 1 || task.Then[0].ID != 3 {
		t.Fatalf("then = %+v", task.Then)
	}
	if waitingWord(task) != "问你" || waitingWord(heyaapi.Task{Decide: true}) != "需要你" {
		t.Fatal("a question says Question, a choice Needs you")
	}
	if !taskAsks(task) {
		t.Fatal("a question waits in Needs you")
	}
	answer := heyaapi.TextAnswer(0, "")
	answer.Attachments = []string{"a"}
	body, _ := json.Marshal(answer)
	if string(body) != `{"index":0,"attachments":["a"]}` {
		t.Fatalf("pictures alone: %s", body)
	}
	plain, _ := json.Marshal(heyaapi.TextAnswer(0, "hi"))
	if string(plain) != `{"index":0,"text":"hi"}` {
		t.Fatalf("no pictures, no field: %s", plain)
	}
}

//,: while the task moves, the first unticked step is marked
// 进行中 by its shape (a dot in the outline), never green; a still task marks
// none, nor does an earlier round.
func TestTaskPlanInProgress(t *testing.T) {
	steps := []heyaapi.PlanStep{{Text: "第一步", Done: true}, {Text: "第二步"}, {Text: "第三步"}}
	if got := planCurrentIndex(steps, true); got != 1 {
		t.Fatalf("the first unticked step: %d", got)
	}
	if got := planCurrentIndex(steps, false); got != -1 {
		t.Fatalf("a still task marks none: %d", got)
	}
	dropped := []heyaapi.PlanStep{{Text: "做网页", Dropped: true}, {Text: "写总结"}}
	if got := planCurrentIndex(dropped, true); got != 1 {
		t.Fatalf("a called-off step is skipped: %d", got)
	}
	if got := planCurrentIndex([]heyaapi.PlanStep{{Text: "全做完", Done: true}}, true); got != -1 {
		t.Fatalf("nothing is left: %d", got)
	}
	task := heyaapi.Task{ID: 1057, Title: "状态", Status: "idle", DisplayState: "working", CreatedAt: at(-5),
		Activity: &heyaapi.TaskActivity{Kind: "working", Step: "第二步"},
		Plan:     &heyaapi.TaskPlan{Done: 1, Total: 2, Steps: steps[:2]}}
	h := newTestApp(t, &testAPI{tasks: []heyaapi.Task{task}, task: heyaapi.TaskDetail{Task: task}}, true)
	h.waitReady(t)
	h.a.selectTask(1057)
	h.a.state.OpenTask(context.Background(), 1057)
	tt := ui.NewTester(h.a.mainView, 1280, 860)
	deadline := time.Now().Add(3 * time.Second)
	for tt.Frame(); !hasText(tt, "展开计划") && time.Now().Before(deadline); tt.Frame() {
		time.Sleep(20 * time.Millisecond)
	}
	if err := tt.Click("展开计划"); err != nil {
		t.Fatal(err)
	}
	tt.Frame()
	mustLabel(t, tt, "第二步")
	if shot := os.Getenv("HEYA_SHOT"); shot != "" {
		saveShot(t, tt, filepath.Join(shot, "task-plan-doing.png"))
	}
}

//,: the plan opens folded to Plan 1/2; a click shows the steps, and a
// click anywhere on them folds them away again.
func TestTaskPlanFolds(t *testing.T) {
	task := heyaapi.Task{ID: 590, Title: "收起计划", Status: "running", DisplayState: "working", CreatedAt: at(-5),
		Plan: &heyaapi.TaskPlan{Done: 1, Total: 2, Steps: []heyaapi.PlanStep{{Text: "第一步", Done: true}, {Text: "第二步"}}}}
	h := newTestApp(t, &testAPI{tasks: []heyaapi.Task{task}, task: heyaapi.TaskDetail{Task: task}}, true)
	h.waitReady(t)
	h.a.selectTask(590)
	h.a.state.OpenTask(context.Background(), 590)
	tt := ui.NewTester(h.a.mainView, 1280, 860)
	deadline := time.Now().Add(3 * time.Second)
	for tt.Frame(); !hasText(tt, "1/2") && time.Now().Before(deadline); tt.Frame() {
		time.Sleep(20 * time.Millisecond)
	}
	if hasText(tt, "第二步") || !hasText(tt, "1/2") {
		t.Fatalf("folded at first: %q", tt.Texts())
	}
	if err := tt.Click("展开计划"); err != nil {
		t.Fatal(err)
	}
	tt.Frame()
	if !hasText(tt, "第二步") {
		t.Fatal("shown on a click")
	}
	// A click on a step's words folds it as well as one on the header.
	r, ok := tt.Find("第二步")
	if !ok {
		t.Fatal("no step to click")
	}
	tt.ClickAt(r.X+r.W/2, r.Y+r.H/2)
	tt.Frame()
	if hasText(tt, "第二步") || !hasText(tt, "1/2") {
		t.Fatal("folded: the count stays, the steps go")
	}
	if err := tt.Click("展开计划"); err != nil {
		t.Fatal(err)
	}
	tt.Frame()
	if !hasText(tt, "第二步") {
		t.Fatal("shown again")
	}
}

//: steps called off say so and leave the count; earlier rounds fold to one line under the plan and open on a click.
func TestTaskPlanDroppedAndEarlier(t *testing.T) {
	var off heyaapi.Task
	if err := json.Unmarshal([]byte(`{"id":8,"status":"closed","plan":{"done":0,"total":0,"dropped":2,"steps":[{"text":"装服务","done":false,"dropped":true}]}}`), &off); err != nil {
		t.Fatal(err)
	}
	if planFraction(off.Plan) != "已叫停" || !off.Plan.Steps[0].Dropped {
		t.Fatalf("called off: %+v", off.Plan)
	}
	task := heyaapi.Task{ID: 904, Title: "重报计划", Status: "running", DisplayState: "working", CreatedAt: at(-5),
		Plan: &heyaapi.TaskPlan{Done: 1, Total: 2, Dropped: 1,
			Steps: []heyaapi.PlanStep{{Text: "查数据", Done: true}, {Text: "写总结"}, {Text: "做网页", Dropped: true}},
			Earlier: []heyaapi.PlanRound{
				{Done: 2, Total: 2, At: 1, Steps: []heyaapi.PlanStep{{Text: "看小红书的图", Done: true}, {Text: "写分析", Done: true}}},
				{Done: 1, Total: 2, At: 2, Steps: []heyaapi.PlanStep{{Text: "画流程图", Done: true}, {Text: "发布网页"}}},
			}}}
	h := newTestApp(t, &testAPI{tasks: []heyaapi.Task{task}, task: heyaapi.TaskDetail{Task: task}}, true)
	h.waitReady(t)
	h.a.selectTask(904)
	h.a.state.OpenTask(context.Background(), 904)
	tt := ui.NewTester(h.a.mainView, 1280, 900)
	deadline := time.Now().Add(3 * time.Second)
	for tt.Frame(); !hasText(tt, "展开计划") && time.Now().Before(deadline); tt.Frame() {
		time.Sleep(20 * time.Millisecond)
	}
	if hasText(tt, "前面还有 2 轮计划") {
		t.Fatal("a folded plan  hides its earlier rounds too")
	}
	if err := tt.Click("展开计划"); err != nil {
		t.Fatal(err)
	}
	tt.Frame()
	if !hasText(tt, "做网页 · 已叫停") || !hasText(tt, "1/2") {
		t.Fatal("the called-off step is marked and out of the count")
	}
	if !hasText(tt, "前面还有 2 轮计划") || hasText(tt, "画流程图") {
		t.Fatal("earlier rounds start folded to one line")
	}
	if err := tt.Click("前面还有 2 轮计划"); err != nil {
		t.Fatal(err)
	}
	tt.Frame()
	if !hasText(tt, "第 2 轮 · 1/2") || !hasText(tt, "画流程图") || !hasText(tt, "第 1 轮 · 2/2") || !hasText(tt, "看小红书的图") {
		t.Fatal("opened: each round with its count and steps, newest first")
	}
	if !hasText(tt, "写总结") {
		t.Fatal("opening the rounds does not fold the plan")
	}
}

func TestTaskPlanAcceptance(t *testing.T) {
	var task heyaapi.Task
	if err := json.Unmarshal([]byte(`{"id":1128,"title":"验收","status":"idle","createdAt":1,"plan":{"done":4,"total":4,"steps":[{"text":"命令通过","done":true,"acceptance":{"kind":"check","command":"npm test","output":"passed"}},{"text":"文件证据","done":true,"acceptance":{"kind":"evidence","path":"/tmp/proof.txt"}},{"text":"真机操作","done":true,"acceptance":{"kind":"unverified","reason":"需要真机"}},{"text":"旧数据","done":true}]}}`), &task); err != nil {
		t.Fatal(err)
	}
	if task.Plan.Steps[0].Acceptance.Command != "npm test" || task.Plan.Steps[1].Acceptance.Path != "/tmp/proof.txt" || task.Plan.Steps[3].Acceptance != nil {
		t.Fatal("acceptance decode")
	}
	h := newTestApp(t, &testAPI{tasks: []heyaapi.Task{task}, task: heyaapi.TaskDetail{Task: task}}, true)
	h.waitReady(t)
	tt := ui.NewTester(func(c *ui.Context) { planSteps(c, task.Plan.Steps, kit.Colors(false), false, false) }, 700, 500)
	tt.Frame()
	mustLabel(t, tt, "真机操作 · 没验: 需要真机")
	mustLabel(t, tt, "命令通过")
	mustLabel(t, tt, "文件证据")
	mustLabel(t, tt, "旧数据")
}

// Completion count and the visible mark agree even when acceptance is unavailable.
func TestTaskPlanUnverifiedStaysChecked(t *testing.T) {
	for _, dark := range []bool{false, true} {
		p := kit.Colors(dark)
		step := heyaapi.PlanStep{Text: "设备操作", Done: true}
		render := func(step heyaapi.PlanStep) *ui.Tester {
			return ui.NewTester(func(c *ui.Context) { planSteps(c, []heyaapi.PlanStep{step}, p, false, false) }, 400, 80)
		}
		verified := render(step).Image()
		step.Acceptance = &heyaapi.PlanAcceptance{Kind: "unverified", Reason: "需要真机"}
		tt := render(step)
		mustLabel(t, tt, "设备操作 · 没验: 需要真机")
		unverified := tt.Image()
		for y := 0; y < 20; y++ {
			for x := 0; x < 15; x++ {
				if verified.At(x, y) != unverified.At(x, y) {
					t.Fatal("unverified completion must retain the same secondary-color checkmark")
				}
			}
		}
	}
}
