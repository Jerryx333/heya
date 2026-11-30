package main

import (
	"encoding/json"
	"testing"
	"time"

	"pal/apps/mac/internal/appstate"
	"pal/apps/mac/internal/palapi"
)

//: a locked task's words never go into the local grey-text history.
func TestCompletionHistorySkipsLockedTask(t *testing.T) {
	now := time.Now()
	h := completionHistory{}
	detail := &palapi.TaskDetail{Task: palapi.Task{ID: 7, Locked: &palapi.TaskLock{Makers: []string{"deepseek"}}},
		Timeline: []palapi.TaskTimelineEntry{{Kind: "owner", Text: "secret plan", At: now.UnixMilli()}}}
	h.observe(appstate.Snapshot{Connection: appstate.Connected, Task: detail})
	if _, ok := h.sources["task:7"]; ok || h.suggest("secret", now) != "" {
		t.Fatalf("locked task in history: %+v", h.sources)
	}
	detail.Task.Locked = nil
	h.observe(appstate.Snapshot{Connection: appstate.Connected, Task: detail})
	if h.suggest("secret", now) != " plan" {
		t.Fatal("an ordinary task's words should be there")
	}
}

// The request a locked new task sends: the selected seat's maker alone, led from
// that seat, no dispatch choice; it does not start with no seat to lock to. The
// notice does not gate it.
func TestLockRequest(t *testing.T) {
	a := &App{}
	plain := palapi.CreateTaskRequest{Prompt: "x", Seat: "claude"}
	if !a.lockRequest(&plain, appstate.Snapshot{}) || plain.Lock != nil || plain.Seat != "claude" {
		t.Fatalf("lock off changed the request: %+v", plain)
	}
	a.lock = newTaskLock{on: true, options: &palapi.TaskLockOptions{Makers: []palapi.TaskLockChoice{
		{Maker: "deepseek", Label: "DeepSeek", Lead: []string{"deepseek-lead"}, Dispatch: []string{"deepseek"}},
		{Maker: "openai", Label: "OpenAI", Lead: []string{"codex"}, Dispatch: []string{"codex", "codex-sol"}}}}}
	a.newSeat = "deepseek-lead"
	snap := appstate.Snapshot{Seats: []palapi.Seat{
		{Name: "deepseek-lead", CanLead: true},
		{Name: "codex", CanLead: true},
	}}
	writer := "codex"
	request := palapi.CreateTaskRequest{Prompt: "x", Seat: "claude", Allow: &palapi.TaskAllow{Write: &writer}}
	// The notice is a reminder, not a gate.
	if !a.lockRequest(&request, snap) || request.Seat != "deepseek-lead" || request.Allow != nil || len(request.Lock.Makers) != 1 || request.Lock.Makers[0] != "deepseek" {
		t.Fatalf("locked request: %+v", request)
	}
	body, _ := json.Marshal(request)
	if string(body) != `{"prompt":"x","seat":"deepseek-lead","lock":{"makers":["deepseek"]}}` {
		t.Fatalf("body: %s", body)
	}
	// The selected seat's maker is what the lock keeps to, whichever maker it is.
	a.newSeat = "codex"
	if request := (palapi.CreateTaskRequest{}); !a.lockRequest(&request, snap) || request.Seat != "codex" || len(request.Lock.Makers) != 1 || request.Lock.Makers[0] != "openai" {
		t.Fatalf("another maker: %+v", request)
	}
	// No seat (Default) has no maker to lock to: the task does not start.
	a.newSeat = ""
	if a.lockRequest(&(palapi.CreateTaskRequest{}), snap) {
		t.Fatal("started with no seat to lock to")
	}
}

//: with the model left on Default the task runs on the Main chat's seat,
// which the row shows; the lock keeps the task to that seat's maker rather than
// asking for a model to be chosen first.
func TestLockDefaultSeatIsTheMainChats(t *testing.T) {
	a := &App{}
	a.lock = newTaskLock{on: true, options: &palapi.TaskLockOptions{Makers: []palapi.TaskLockChoice{
		{Maker: "anthropic", Label: "Anthropic", Lead: []string{"claude-opus"}},
		{Maker: "openai", Label: "OpenAI", Lead: []string{"codex"}}}}}
	snap := appstate.Snapshot{
		Seats:    []palapi.Seat{{Name: "claude-opus", Label: "Opus", CanMain: true, CanLead: true}, {Name: "codex", Label: "Codex", CanLead: true}},
		MainSeat: &palapi.MainSeat{Seat: "claude-opus", Label: "Opus"},
	}
	request := palapi.CreateTaskRequest{Prompt: "x"}
	if !a.lockRequest(&request, snap) {
		t.Fatalf("Default 锁不上：%s", a.taskFormErr)
	}
	if request.Seat != "claude-opus" || request.Lock == nil || len(request.Lock.Makers) != 1 || request.Lock.Makers[0] != "anthropic" {
		t.Fatalf("Default 该锁到主会话的座位和厂商：%+v %+v", request.Seat, request.Lock)
	}
	snap.MainSeat = nil // no Main chat seat known: nothing to lock to yet
	request = palapi.CreateTaskRequest{Prompt: "x"}
	if a.lockRequest(&request, snap) {
		t.Fatal("没有主会话座位时不该开单")
	}
}
