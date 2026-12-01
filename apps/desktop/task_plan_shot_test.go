package main

import (
	"bytes"
	"context"
	"image"
	"image/color"
	"image/png"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
)

// TestHeyaStep2Shots saves Heya step 2  for the owner to look at, dark:
// HEYA_SHOT=<dir>. A task's plan on its page and 2/5 on its row, a task with a
// question in Needs you, and a question card's answer with a picture. Off by default.
func TestHeyaStep2Shots(t *testing.T) {
	dir := os.Getenv("HEYA_SHOT")
	if dir == "" {
		t.Skip("HEYA_SHOT not set")
	}
	plan := &heyaapi.TaskPlan{Done: 3, Total: 5, Steps: []heyaapi.PlanStep{
		{Text: "读规格和设计稿", Done: true, Acceptance: &heyaapi.PlanAcceptance{Kind: "evidence", Path: "/Users/demo/notes/读后笔记.md"}}, {Text: "改首页分组和任务行", Done: true, Acceptance: &heyaapi.PlanAcceptance{Kind: "check", Command: "npm test -- test/heya-step2.test.ts", Output: "# pass 38"}}, {Text: "任务页顶部列出清单", Done: true, Acceptance: &heyaapi.PlanAcceptance{Kind: "unverified", Reason: "要老板在手机上看"}},
		{Text: "跑相关测试", Done: false}, {Text: "Mac 和 iPhone 各截一张图", Done: false}}}
	running := heyaapi.Task{ID: 537, Title: "Heya 第二步：问你、计划清单、做完后触发", Status: "running", DisplayState: "working", Dir: "/Users/demo/code/heya",
		CreatedAt: at(-40), TurnAt: at(-2), Step: &heyaapi.TaskStep{Summary: "跑相关测试", At: at(-1)}, Plan: &heyaapi.TaskPlan{Done: 3, Total: 5},
		Activity: &heyaapi.TaskActivity{Kind: "working", Step: "跑相关测试"}}
	asks := heyaapi.Task{ID: 540, Title: "注册海外账号", Status: "idle", DisplayState: "done", Decide: true, Asks: true, Dir: "/Users/demo/notes", CreatedAt: at(-90), ReportedAt: at(-3), LatestReport: "r540"}
	other := heyaapi.Task{ID: 538, Title: "每周性能与架构体检", Status: "running", DisplayState: "working", Dir: "/Users/demo/code/heya", CreatedAt: at(-20), TurnAt: at(-1),
		Step: &heyaapi.TaskStep{Summary: "读 daemon 日志", At: at(-1)}, Plan: &heyaapi.TaskPlan{Done: 1, Total: 4}}
	done := heyaapi.Task{ID: 531, Title: "daemon 每秒任务检查合成一次", Status: "idle", DisplayState: "done", Dir: "/Users/demo/code/heya", CreatedAt: at(-200), ReportedAt: at(-30), Plan: &heyaapi.TaskPlan{Done: 4, Total: 4}}
	detail := running
	detail.Plan = plan
	detail.Then = []heyaapi.TaskThen{{ID: 31, Title: "第二步上线"}}
	index := 0
	question := &heyaapi.Question{ID: "q537", Index: 0, Kind: "ask", ExpiresAt: at(50), Item: heyaapi.QuestionItem{Question: "清单放在任务页顶部还是折叠起来？", Options: []heyaapi.QuestionOption{
		{Label: "顶部展开", Description: "一进任务页就看到做到哪一步"}, {Label: "折叠", Description: "只留一行 Plan 3/5，点开再看"}}}}
	api := &testAPI{tasks: []heyaapi.Task{running, asks, other, done},
		task: heyaapi.TaskDetail{Task: detail, Timeline: []heyaapi.TaskTimelineEntry{
			{Kind: "heya", At: at(-40), Text: "Heya 第二步：问你进 Needs you、计划清单、某单做完后触发。"},
			{Kind: "report", At: at(-10), Text: "服务端和 Mac 做完了，正在跑相关测试。"},
		}},
		pending: []heyaapi.PendingItem{{Target: "question", ID: "q537", Index: &index, Outlet: "app", CreatedAt: at(-1), ExpiresAt: at(50), EventID: 90, Question: question}},
	}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.a.selectTask(537)
	h.a.state.OpenTask(context.Background(), 537)
	tt := ui.NewTester(h.a.mainView, 1280, 860)
	tt.SetDark(true)
	deadline := time.Now().Add(3 * time.Second)
	for tt.Frame(); !hasText(tt, "跑相关测试") && time.Now().Before(deadline); tt.Frame() {
		time.Sleep(20 * time.Millisecond)
	}
	mustLabel(t, tt, "Heya 有个问题")
	mustLabel(t, tt, "Heya 在做：跑相关测试")
	saveShot(t, tt, filepath.Join(dir, "mac-task-now.png"))
	saveShot(t, tt, filepath.Join(dir, "mac-task-plan-dark.png"))
	// The first unticked step (跑相关测试) marked 进行中 by a dot in its box.
	mustClick(t, tt, "展开计划")
	tt.Frame()
	mustLabel(t, tt, "跑相关测试")
	saveShot(t, tt, filepath.Join(dir, "mac-task-plan-doing.png"))

	// The question card, a picture attached to the answer.
	var shot bytes.Buffer
	img := image.NewRGBA(image.Rect(0, 0, 320, 200))
	for y := 0; y < 200; y++ {
		for x := 0; x < 320; x++ {
			img.Set(x, y, color.RGBA{uint8(60 + x/4), uint8(70 + y/4), 110, 255})
		}
	}
	if err := png.Encode(&shot, img); err != nil {
		t.Fatal(err)
	}
	for _, card := range openCards(h.a.state.Snapshot()) {
		if card.ID == "q537" {
			h.a.selectCard(card)
			h.a.addBytes(h.a.cardAttach(card.Key()), "截图.png", shot.Bytes())
			h.a.cardDraft[card.Key()] = "照这张图的样子"
		}
	}
	for tt.Frame(); !hasLabel(tt, "查看 截图.png") && time.Now().Before(deadline.Add(3*time.Second)); tt.Frame() {
		time.Sleep(20 * time.Millisecond)
	}
	_ = appstate.Snapshot{}
	saveShot(t, tt, filepath.Join(dir, "mac-question-picture-dark.png"))
}
