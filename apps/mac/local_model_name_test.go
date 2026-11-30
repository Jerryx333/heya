package main

import (
	"testing"

	"pal/apps/mac/internal/palapi"
)

//: a local model was said "Claude Code · 家里那台的本地模型 · …", read as
// Claude and cut before the model. It is said model first, without the tool.
func TestLocalModelSaidModelFirst(t *testing.T) {
	str := func(s string) *string { return &s }
	seat := palapi.Seat{Name: "claude-code/local-qwen:qwen36", Label: "Claude Code · 家里那台的本地模型 · Qwen3.6 Heretic",
		Adapter: "claude", Local: true, Model: str("qwen36"), CanLead: true}
	want := "Qwen3.6 Heretic · 家里那台的本地模型"
	if got := taskModelName(palapi.Task{Seat: str(seat.Name)}, []palapi.Seat{seat}); got != want {
		t.Fatalf("task chip = %q, want %q", got, want)
	}
	// The running task's menu offers a local seat no model list: its row.
	a := &App{}
	choices := a.seatChoices([]palapi.Seat{seat}, func(palapi.Seat) []palapi.ModelOption { return nil }, func(string) string { return "" })
	if len(choices) != 1 || choices[0].name != want || choices[0].accountLabel != "家里那台的本地模型" {
		t.Fatalf("menu row = %+v, want name %q", choices, want)
	}
	if got := seatModelLabel(palapi.Seat{Name: "x", Label: "本地 Qwen"}); got != "本地 Qwen" {
		t.Fatalf("short label = %q", got)
	}
}
