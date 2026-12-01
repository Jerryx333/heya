package main

import (
	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"testing"
)

func TestHereOnlyNewTaskCells(t *testing.T) {
	tier := "medium"
	o := heyaapi.TaskOptions{
		Models:    []heyaapi.TaskOptionModel{{Choice: "anthropic/claude-opus-5-5", Selection: heyaapi.ModelRef{NS: "anthropic", ID: "claude-opus-5-5"}, Label: "Opus 5.5", Efforts: []*string{&tier}}},
		Computers: []heyaapi.TaskOptionComputer{{ID: "local", Name: "office", Self: true}, {ID: "home", Name: "home"}},
		Cells:     []heyaapi.TaskCell{{Choice: "anthropic/claude-opus-5-5", Effort: &tier, Computer: "local", State: "ready"}, {Choice: "anthropic/claude-opus-5-5", Effort: &tier, Computer: "home", State: "metered-consent"}},
	}
	a := &App{taskOptions: &o, newModel: taskModelPick{"anthropic/claude-opus-5-5", "claude-opus-5-5", "medium"}, newComputer: "home"}
	request := heyaapi.CreateTaskRequest{Seat: "office-account", Computer: "home"}
	cell := a.exactRequest(appstate.Snapshot{}, &request)
	if cell.State != "metered-consent" || request.MeteredOK {
		t.Fatal("metered must require per-task consent")
	}
	if request.Seat != "" || request.Selection == nil || request.Selection.Model.ID != "claude-opus-5-5" {
		t.Fatalf("exact model payload: %#v", request)
	}
	if got := o.Cell(o.Models[0].Choice, "medium", ""); got.Computer != "local" {
		t.Fatal("auto must select ready only")
	}
	// Offline, absent model and unsupported effort remain exact refusals in both directions.
	for _, why := range []string{"computer-offline", "model-missing", "effort-unsupported", "computer-old"} {
		o.Cells[1].State = "blocked"
		o.Cells[1].Why = why
		if got := o.Cell(o.Models[0].Choice, "medium", "home"); got.Why != why || taskCellNote(got) == "" {
			t.Fatal(why)
		}
	}
	// Local Qwen on home only: even when the origin is unavailable Auto sees only home's ready cell.
	o.Cells = []heyaapi.TaskCell{{Choice: "local/qwen", Computer: "local", State: "blocked", Why: "computer-offline"}, {Choice: "local/qwen", Computer: "home", State: "ready"}}
	if got := o.Cell("local/qwen", "", ""); got.Computer != "home" {
		t.Fatal("local model must go to its ready home")
	}
}
