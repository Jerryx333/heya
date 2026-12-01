package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
)

//: the pickers hold the tools Settings → AI → Agent has on. A model only a handed-jobs tool has
// (WorkBuddy's Hy4) is listed greyed with 「只在 WorkBuddy 里能用，不能主导任务」, one paused in Settings with
// 「在设置里暂停了」, in New task's menu and in a task's own model menu alike.
func handedOnlyOptions() heyaapi.TaskOptions {
	str := func(s string) *string { return &s }
	anthropic, openai, tencent := "anthropic", "openai", "tencent"
	high := "high"
	return heyaapi.TaskOptions{
		Models: []heyaapi.TaskOptionModel{
			{Choice: "anthropic/claude-opus-5-5", Selection: heyaapi.ModelRef{NS: "anthropic", ID: "claude-opus-5-5"}, Label: "Opus 5.5", Maker: &anthropic, Efforts: []*string{str("high")}},
			{Choice: "openai/gpt-6-astra", Selection: heyaapi.ModelRef{NS: "openai", ID: "gpt-6-astra"}, Label: "GPT-6-Astra", Maker: &openai, Efforts: []*string{str("high")}},
			{Choice: "tencent/hy4-preview", Selection: heyaapi.ModelRef{NS: "tencent", ID: "hy4-preview"}, Label: "Hy4 Preview", Maker: &tencent, Efforts: []*string{nil}},
		},
		Computers: []heyaapi.TaskOptionComputer{{ID: "local", Name: "example-userdeMacBook-Pro", Self: true}},
		Cells: []heyaapi.TaskCell{
			{Choice: "anthropic/claude-opus-5-5", Effort: &high, Computer: "local", State: "ready", Billing: "subscription"},
			{Choice: "openai/gpt-6-astra", Effort: &high, Computer: "local", State: "blocked", Why: "paused"},
			{Choice: "tencent/hy4-preview", Computer: "local", State: "blocked", Why: "cannot-lead", Tool: "WorkBuddy"},
		},
	}
}

func TestNewTaskMenuSaysWhyHandedOnlyAndPaused(t *testing.T) {
	dir := os.Getenv("HEYA_SHOT")
	o := handedOnlyOptions()
	h := newTestApp(t, &testAPI{}, true)
	h.waitReady(t)
	h.a.taskOptions = &o
	tt := h.main(t)
	h.a.newModel = taskModelPick{"anthropic/claude-opus-5-5", "claude-opus-5-5", "high"}
	h.a.seatMenu = true
	tt.Frame()
	tt.Frame()
	mustClick(t, tt, "腾讯混元")
	tt.Frame()
	mustLabel(t, tt, "Hy4 Preview")
	if !textHas(tt, "只在 WorkBuddy 里能用，不能主导任务") {
		t.Errorf("只在派活工具里的模型该灰掉写明只在哪个工具里：%q", tt.Texts())
	}
	if dir != "" {
		saveShot(t, tt, filepath.Join(dir, "new-task-handed-only.png"))
	}
	mustClick(t, tt, "OpenAI")
	tt.Frame()
	if !textHas(tt, "模型已暂停") || !textHas(tt, "去打开") {
		t.Errorf("设置里暂停的模型该灰掉写「模型已暂停」、旁边给「去打开」（需求屏 10）：%q", tt.Texts())
	}
	if dir != "" {
		saveShot(t, tt, filepath.Join(dir, "new-task-paused.png"))
	}
	// A greyed row cannot be picked.
	mustClick(t, tt, "腾讯混元")
	tt.Frame()
	mustClick(t, tt, "Hy4 Preview")
	tt.Frame()
	if h.a.newModel.seat == "tencent/hy4-preview" {
		t.Fatal("灰掉的模型不该被选上")
	}
}

func TestTaskModelMenuListsHandedOnlyGreyed(t *testing.T) {
	dir := os.Getenv("HEYA_SHOT")
	str := func(s string) *string { return &s }
	seat, effort, model := "claude-opus", "high", "claude-opus-5-5"
	task := heyaapi.Task{ID: 9, Title: "换个模型做", Status: "idle", CreatedAt: at(-30), Dir: "/tmp/report", Seat: &seat, Model: &model, Effort: &effort}
	api := &testAPI{tasks: []heyaapi.Task{task}, task: heyaapi.TaskDetail{Task: task}, seats: heyaapi.SeatsResponse{
		Seats:  []heyaapi.Seat{{Name: "claude-opus", Label: "Opus 5.5", Adapter: "claude", Model: str("claude-opus-5-5"), Effort: str("high"), CanLead: true}},
		Models: heyaapi.SeatModels{Claude: []heyaapi.ModelOption{{ID: "claude-opus-5-5", Label: "Opus 5.5", Efforts: []string{"high"}}}},
	}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	o := handedOnlyOptions()
	million := 1_000_000
	o.Models[0].ContextWindow = &million
	h.a.taskSelection.options, h.a.taskSelection.at = &o, h.a.now()
	tt := h.main(t)
	h.a.state.RefreshSeats(h.a.context())
	h.waitUntil(t, "读到座位", func(s appstate.Snapshot) bool { return len(s.Seats) == 1 })
	mustClick(t, tt, "换个模型做")
	h.waitUntil(t, "读到任务详情", func(s appstate.Snapshot) bool { return s.Task != nil })
	tt.Frame()
	mustClick(t, tt, "Opus 5.5 · 高")
	tt.Frame()
	mustClick(t, tt, "腾讯混元")
	tt.Frame()
	mustLabel(t, tt, "Hy4 Preview")
	if !textHas(tt, "只在 WorkBuddy 里能用，不能主导任务") {
		t.Errorf("会话里换模型也该列出只在派活工具里的模型并写原因：%q", tt.Texts())
	}
	if dir != "" {
		saveShot(t, tt, filepath.Join(dir, "task-model-handed-only.png"))
	}
	// The seat menu already has Opus: the table's copy is not listed twice.
	mustClick(t, tt, "Claude") // the seat's Agent · 供应商 group
	tt.Frame()
	// A seat's row says how much its model reads, from the table's row with that id (需求屏 10).
	if !textHas(tt, "一次能读 约 75 万字") {
		t.Errorf("会话里的模型行该写一次能读多少：%q", tt.Texts())
	}
	if n := strings.Count(strings.Join(tt.Texts(), "\n"), "Opus 5.5\n"); n > 2 {
		t.Errorf("Opus 不该从表里再列一行：%q", tt.Texts())
	}
}

func textHas(tt interface{ Texts() []string }, s string) bool {
	for _, text := range tt.Texts() {
		if strings.Contains(text, s) {
			return true
		}
	}
	return false
}
