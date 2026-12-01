package main

import (
	"testing"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
)

//: a task on a seat alias ('claude-opus') whose menu rows are the catalog's
// full names opened on no maker and an empty model column. leadPick (the full pick) finds its row.
func TestTaskModelMenuOpensOnAliasSeat(t *testing.T) {
	str := func(s string) *string { return &s }
	tiers := []string{"low", "medium", "high"}
	seat, effort, model, pick := "claude-opus", "medium", "claude-opus-5-5", "claude-code/claude-93cd71a3:claude-opus-5-5@medium"
	task := heyaapi.Task{ID: 9, Title: "别名座位的任务", Status: "idle", CreatedAt: at(-30), Dir: "/tmp/report", Seat: &seat, Model: &model, Effort: &effort, LeadPick: &pick}
	api := &testAPI{tasks: []heyaapi.Task{task}, task: heyaapi.TaskDetail{Task: task}, seats: heyaapi.SeatsResponse{
		Seats: []heyaapi.Seat{
			{Name: "claude-code/claude-93cd71a3:claude-opus-5-5", Label: "Claude Code · Claude", Adapter: "claude", Model: str("claude-opus-5-5"), Effort: str("medium"), CanLead: true},
			{Name: "codex", Label: "Codex · GPT-6-Astra", Adapter: "codex", Model: str("gpt-6-astra"), Effort: str("high"), CanLead: true},
		},
		Models: heyaapi.SeatModels{
			Claude: []heyaapi.ModelOption{{ID: "claude-opus-5-5", Label: "Opus 5.5", Efforts: tiers}, {ID: "claude-fable-5-2", Label: "Fable 5.2", Efforts: tiers}},
		},
	}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	tt := h.main(t)
	h.a.state.RefreshSeats(h.a.context())
	h.waitUntil(t, "读到座位", func(s appstate.Snapshot) bool { return len(s.Seats) == 2 && len(s.SeatModels.Claude) > 0 })
	mustClick(t, tt, "别名座位的任务")
	h.waitUntil(t, "读到任务详情", func(s appstate.Snapshot) bool { return s.Task != nil })
	tt.Frame()
	h.a.taskModelMenu = true
	tt.Frame()
	tt.Frame()
	// Opened on the Agent · provider in use: its models are listed without a click, and the tiers of the one in use.
	for _, label := range []string{"全部", "Claude Code", "Opus 5.5", "Fable 5.2", "思考深度", "高"} {
		mustLabel(t, tt, label)
	}
	if h.a.taskBrowse.maker != "via:Claude Code" {
		t.Fatalf("菜单打开停在 %q，应停在 Claude Code", h.a.taskBrowse.maker)
	}
	// The other way round (老板's second screenshot,  itself): the task on the full name, the account's
	// row the main chat's alias, which says its own full name in Pick.
	rows := []heyaapi.Seat{{Name: "claude-code/claude:opus"}, {Name: "claude-opus", Pick: "claude-code/claude-93cd71a3:claude-fable-5-2@medium"}}
	if got := taskMenuRow(rows, "claude-code/claude-93cd71a3:claude-opus-5-5@medium", ""); got != "claude-opus" {
		t.Fatalf("alias row = %q", got)
	}
	if got := taskMenuRow(nil, "claude-opus", ""); got != "claude-opus" {
		t.Fatalf("no row: %q", got)
	}
}
