package main

import (
	"context"
	"strconv"
	"strings"
	"testing"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
)

// A page whose last report asks the owner to decide but shows no 按建议做
// notes why in the log, and that it shows once it does.
func TestAdviceButtonSaysWhyItIsMissing(t *testing.T) {
	report := heyaapi.TaskTimelineEntry{Kind: "report", At: at(-1), Text: "做完了。\n\n要你定：加不加难度开关？我建议加。"}
	api := &testAPI{tasks: []heyaapi.Task{{ID: 9, Title: "研究句乐部", Status: "running", CreatedAt: at(-30), Decide: true, Advice: true}}}
	api.task = heyaapi.TaskDetail{Task: api.tasks[0], Timeline: []heyaapi.TaskTimelineEntry{{Kind: "owner", At: at(-5), Text: "看看"}, report}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	tt := h.main(t)
	mustClick(t, tt, "研究句乐部")
	h.waitUntil(t, "读到任务详情", func(s appstate.Snapshot) bool { return s.Task != nil && !s.TaskLoading })
	tt.Frame()
	key := "9:" + strconv.FormatInt(report.At, 10)
	// Running: the report's own button waits, the box's 按建议做 stays.
	if got := h.a.adviceLogged[key]; !strings.Contains(got, "status=running") || countLabel(tt, "按建议做") == 0 {
		t.Fatalf("a page still running should say so: %q", got)
	}
	api.mu.Lock()
	api.task.Task.Status = "idle"
	api.mu.Unlock()
	h.a.state.RefreshTask(context.Background(), 9)
	tt.Frame()
	if got := h.a.adviceLogged[key]; got != "shown" || countLabel(tt, "按建议做") == 0 {
		t.Fatalf("once idle the button shows and the log says so: %q", got)
	}
}
