package main

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/heyaapi"
)

// TestTaskStopShots saves a stopped task's card ( ⑥, 需求屏 11) for the evidence page: HEYA_SHOT=<dir>.
// The card is the daemon's (src/agent/task-stop.ts), drawn by the existing question card; its words here are
// the zh strings the daemon writes. Off by default.
func TestTaskStopShots(t *testing.T) {
	dir := os.Getenv("HEYA_SHOT")
	if dir == "" {
		t.Skip("HEYA_SHOT not set")
	}
	task := heyaapi.Task{ID: 812, Title: "修登录页", Status: "idle", DisplayState: "done", Decide: true, Asks: true, Dir: "/Users/demo/code/app",
		CreatedAt: at(-30), ReportedAt: at(-2)}
	index, taskID := 0, int64(812)
	question := &heyaapi.Question{ID: "qstop", Index: 0, Kind: "ask", ExpiresAt: at(60 * 24), Item: heyaapi.QuestionItem{Header: "任务停下了",
		Question: "做这条时Claude 订阅额度用完了，任务先停下，没有自动换人重做。\n这条：「把登录页改好」\n" +
			"它已经动过手，调用过这些会改东西的工具：\n- Edit /Users/demo/code/app/src/login.ts\n- Bash npm test\n" +
			"不确定的：\n- 最后一个调用有没有跑完不知道：Bash npm test\n- 它停在哪一步、后面还打算做什么不知道\n恢复时间未知。",
		Options: []heyaapi.QuestionOption{
			{Label: "换个模型继续这个任务", Description: "在任务页顶上的模型菜单里换，换好就接着做。同一家的另一个号不行（额度用完不换号接着用）。"},
			{Label: "这次用按量付费的 Kimi 按量（需要你确认）", Description: "只这个任务、这一次，按用量收费；换过去前还会查锁定和隐私。"},
			{Label: "Claude 恢复后自动继续", Description: "Heya 每 10 分钟查一次 Claude 好没好，好了就接着做，不用你再点。"},
		}}}
	api := &testAPI{tasks: []heyaapi.Task{task},
		task: heyaapi.TaskDetail{Task: task, Timeline: []heyaapi.TaskTimelineEntry{
			{Kind: "heya", At: at(-30), Text: "把登录页改好"},
			{Kind: "report", At: at(-2), Text: "heya 这一轮因为 API 出错中断（rate_limit）。Claude 订阅额度用完了，任务停下来等你选怎么办，没有自动换人重做。"},
		}},
		pending: []heyaapi.PendingItem{{Target: "question", ID: "qstop", Index: &index, Outlet: "app", CreatedAt: at(-1), ExpiresAt: at(60 * 24), EventID: 91, Question: question, Task: &taskID}},
	}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.a.selectTask(812)
	h.a.state.OpenTask(context.Background(), 812)
	for _, dark := range []bool{false, true} {
		tt := ui.NewTester(h.a.mainView, 1280, 900)
		tt.SetDark(dark)
		deadline := time.Now().Add(3 * time.Second)
		for tt.Frame(); !hasText(tt, "Claude 恢复后自动继续") && time.Now().Before(deadline); tt.Frame() {
			time.Sleep(20 * time.Millisecond)
		}
		mustLabel(t, tt, "Claude 恢复后自动继续")
		name := "mac-task-stop-light.png"
		if dark {
			name = "mac-task-stop-dark.png"
		}
		saveShot(t, tt, filepath.Join(dir, name))
	}
}
