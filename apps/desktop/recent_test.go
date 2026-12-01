package main

import (
	"context"
	"encoding/json"
	"testing"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
)

// TestNewTaskMenuListsTheDirsTasksUsed: the directory menu has heya's list of
// the directories tasks worked in, full paths, then one chosen here.
func TestNewTaskMenuListsTheDirsTasksUsed(t *testing.T) {
	api := &testAPI{dirs: []string{"/work/heya", "/work/heya"}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.waitUntil(t, "读到最近目录", func(s appstate.Snapshot) bool { return len(s.TaskDirs) == 2 })
	h.a.rememberDir("/work/new")
	h.a.rememberDir("/work/heya")
	h.a.dirMenu = true
	tt := h.main(t)
	for _, dir := range []string{"/work/heya", "/work/heya", "/work/new"} {
		mustLabel(t, tt, dir)
	}
	// A task made in a new directory comes back in heya's list.
	api.mu.Lock()
	api.dirs = []string{"/work/new", "/work/heya", "/work/heya"}
	api.mu.Unlock()
	if _, err := h.a.state.CreateTask(context.Background(), heyaapi.CreateTaskRequest{Prompt: "做事", Cwd: "/work/new"}); err != nil {
		t.Fatal(err)
	}
	if got := h.a.state.Snapshot().TaskDirs; len(got) != 3 || got[0] != "/work/new" {
		t.Fatalf("建完任务没重读最近目录：%q", got)
	}
}

// TestMainChatShowsItsDirAndAgent: the chat box says where the main session
// works and on which seat, and follows a seat change once the session turns.
func TestMainChatShowsItsDirAndModel(t *testing.T) {
	api := &testAPI{seats: heyaapi.SeatsResponse{
		Seats: []heyaapi.Seat{{Name: "claude-opus", Label: "Opus", CanMain: true}, {Name: "codex", Label: "Codex", CanMain: true}},
		Main:  &heyaapi.MainSeat{Seat: "claude-opus", Label: "Opus"},
	}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.waitUntil(t, "读到座位", func(s appstate.Snapshot) bool { return s.MainSeat != nil })
	tt := h.chat(t)
	mustLabel(t, tt, "Heya 主目录")
	mustLabel(t, tt, "Opus")

	api.mu.Lock()
	model := "gpt-6.1-sol"
	api.seats.Main = &heyaapi.MainSeat{Seat: "codex", Label: "Codex", Model: &model}
	api.mu.Unlock()
	frame := func(state string) {
		data, _ := json.Marshal(map[string]string{"state": state, "reason": "new"})
		h.a.state.HandleFrame(context.Background(), "session", data)
	}
	frame("rotating")
	frame("ready")
	h.waitUntil(t, "换座位后重读", func(s appstate.Snapshot) bool { return s.MainSeat != nil && s.MainSeat.Seat == "codex" })
	tt.Frame()
	mustLabel(t, tt, "GPT-6.1-Sol")
}

func TestModelName(t *testing.T) {
	for model, want := range map[string]string{
		"claude-opus-5-5":           "Opus 5.5",
		"claude-sonnet-5-5":         "Sonnet 5.5",
		"claude-haiku-4-5-20251001": "Haiku 4.5",
		"opus":                      "Opus",
		"gpt-6.1-sol":               "GPT-6.1-Sol",
		"gpt-5.5":                   "GPT-5.5",
		"qwen36-heretic-heya":        "本地 Qwen",
	} {
		if got := modelName(&model, "本地 Qwen"); got != want {
			t.Errorf("modelName(%q) = %q, want %q", model, got, want)
		}
	}
	if got := modelName(nil, "Codex"); got != "Codex" {
		t.Errorf("no model: %q", got)
	}
	seat, model := "claude-opus", "claude-opus-5-5"
	seats := []heyaapi.Seat{{Name: "claude-opus", Label: "Opus 5.5 · 写"}}
	if got := taskModelName(heyaapi.Task{Seat: &seat, Model: &model}, seats); got != "Opus 5.5" {
		t.Errorf("task with a model: %q", got)
	}
	effort := "high"
	if got := taskModelName(heyaapi.Task{Seat: &seat, Model: &model, Effort: &effort}, seats); got != "Opus 5.5 · 高" {
		t.Errorf("task with a tier: %q", got)
	}
	if got := taskModelName(heyaapi.Task{Seat: &seat}, seats); got != "Opus 5.5 · 写" {
		t.Errorf("task without a model: %q", got)
	}
	if got := taskModelName(heyaapi.Task{}, seats); got != "默认" {
		t.Errorf("old task: %q", got)
	}
	// What the session really runs on wins once the detail has it.
	low, max := "low", "max"
	var detail heyaapi.TaskDetail
	if err := json.Unmarshal([]byte(`{"task":{"id":123,"seat":null,"model":null,"effort":null,
		"actual":{"model":"claude-opus-4-8","effort":"low","switched":{"from":"claude-opus-5-5"}}},"timeline":[]}`), &detail); err != nil {
		t.Fatal(err)
	}
	if got := taskModelName(detail.Task, seats); got != "Opus 4.8（被安全机制换的）· 低" {
		t.Errorf("switched by the safeguards: %q", got)
	}
	if got := taskModelName(heyaapi.Task{Seat: &seat, Model: &model, Effort: &max, Actual: &heyaapi.TaskActual{Model: "claude-opus-5-5", Effort: &low}}, seats); got != "Opus 5.5 · 低" {
		t.Errorf("tier as it runs: %q", got)
	}
	if got := taskModelName(heyaapi.Task{Seat: &seat, Actual: &heyaapi.TaskActual{Model: "qwen36-heretic-heya"}}, seats); got != "Opus 5.5 · 写" {
		t.Errorf("a local model is said by its seat: %q", got)
	}
}
