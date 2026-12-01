package main

import (
	"context"
	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"strings"
	"testing"

	"heya/apps/desktop/internal/ui/kit"

	"github.com/egoist/mygo/ui"
)

func TestDispatchLine(t *testing.T) {
	seat := "codex"
	opus := heyaapi.Selection{Model: heyaapi.ModelRef{NS: "anthropic", ID: "claude-opus-5-5"}}
	s := appstate.Snapshot{
		MainSeat:      &heyaapi.MainSeat{Seat: "claude", Label: "Claude Code"},
		Seats:         []heyaapi.Seat{{Name: seat, Label: "Codex"}},
		Tasks:         []heyaapi.Task{{ID: 7, Seat: &seat}, {ID: 9, Kind: "codex", Selection: &opus}, {ID: 10, Kind: "codex"}},
		OwnerSessions: []heyaapi.OwnerSession{{ID: "abc", Agent: "codex"}},
		SeatStatus:    &heyaapi.SeatStatusResponse{},
	}
	// The options table is what the model chip reads; dispatchLine must use the same name function (selectionName).
	options := &heyaapi.TaskOptions{Models: []heyaapi.TaskOptionModel{{Choice: "anthropic/claude-opus-5-5", Label: "Opus 5.5 自家"}}}
	for _, tc := range []struct {
		owner   heyaapi.DispatchOwner
		options *heyaapi.TaskOptions
		want    string
	}{
		{heyaapi.DispatchOwner{Kind: "main"}, nil, "由 Claude Code 回答 · 允许派单"},
		{heyaapi.DispatchOwner{Kind: "task", Task: 7}, nil, "由 Codex 回答 · 允许派单"},
		{heyaapi.DispatchOwner{Kind: "session", Session: "abc"}, nil, "由 Codex 回答 · 允许派单"},
		{heyaapi.DispatchOwner{Kind: "task", Task: 8}, nil, "允许派单"},
		// A task another computer runs exactly: no seat here, named by its selection's model.
		{heyaapi.DispatchOwner{Kind: "task", Task: 9}, nil, "由 Opus 5.5 回答 · 允许派单"},
		// Same names as the model chip: the options table's label wins once it is loaded.
		{heyaapi.DispatchOwner{Kind: "task", Task: 9}, options, "由 Opus 5.5 自家 回答 · 允许派单"},
		// No seat and no selection keeps the old Kind fallback.
		{heyaapi.DispatchOwner{Kind: "task", Task: 10}, nil, "由 codex 回答 · 允许派单"},
	} {
		if got := dispatchLine(s, tc.owner, tc.options); got != tc.want {
			t.Errorf("owner %+v: got %q, want %q", tc.owner, got, tc.want)
		}
	}
	// The peer task's line is never empty and never names the stand-in kind.
	if line := dispatchLine(s, heyaapi.DispatchOwner{Kind: "task", Task: 9}, nil); line == "" || strings.Contains(line, "codex") {
		t.Fatalf("peer task line must show its model, not empty or codex: %q", line)
	}
	main := heyaapi.DispatchOwner{Kind: "main"}
	s.SeatStatus.Dispatch.Off = true
	if got := dispatchLine(s, main, nil); got != "由 Claude Code 回答 · 禁止派单" {
		t.Fatal(got)
	}
	// The detail view can arrive before the task list and takes precedence, selection included.
	s.Task = &heyaapi.TaskDetail{Task: heyaapi.Task{ID: 9, Kind: "codex", Selection: &opus}}
	if got := dispatchLine(s, heyaapi.DispatchOwner{Kind: "task", Task: 9}, nil); got != "由 Opus 5.5 回答 · 禁止派单" {
		t.Fatal(got)
	}
	// Ongoing dispatches and daily totals must not hide the switch or lead.
	s.SeatStatus.Dispatches = []heyaapi.Dispatch{{Owner: main, State: "running", Seat: "worker"}}
	s.SeatStatus.DispatchToday = []heyaapi.DispatchToday{{Owner: main, Count: 9, Failed: 1}}
	if got := dispatchLine(s, main, nil); got != "由 Claude Code 回答 · 禁止派单" {
		t.Fatal(got)
	}
	s.SeatStatus = nil
	if got := dispatchLine(s, main, nil); got != "由 Claude Code 回答 · 派单状态未知" {
		t.Fatal(got)
	}
	// Detail may arrive before the task list, and takes precedence over it.
	s.Task = &heyaapi.TaskDetail{Task: heyaapi.Task{ID: 7, Kind: "claude"}}
	if got := dispatchLine(s, heyaapi.DispatchOwner{Kind: "task", Task: 7}, nil); got != "由 claude 回答 · 派单状态未知" {
		t.Fatal(got)
	}
}

func TestDispatchesIdleTaskAndChat(t *testing.T) {
	task := heyaapi.Task{ID: 7, Title: "Idle task", Status: "idle", CreatedAt: at(-30)}
	api := &testAPI{tasks: []heyaapi.Task{task}, task: heyaapi.TaskDetail{Task: task}}
	api.seatStatus.Dispatches = []heyaapi.Dispatch{
		{Owner: heyaapi.DispatchOwner{Kind: "task", Task: 7}, Seat: "task-worker", Repo: "heya", State: "running", StartedAt: at(-12)},
		{Owner: heyaapi.DispatchOwner{Kind: "main"}, Seat: "chat-worker", Repo: "heya", State: "running", StartedAt: at(-12)},
		{Owner: heyaapi.DispatchOwner{Kind: "task", Task: 8}, Seat: "other-worker", State: "running", StartedAt: at(-12)},
	}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.waitUntil(t, "dispatches", func(s appstate.Snapshot) bool { return s.SeatStatus != nil })
	tt := h.main(t)
	mustClick(t, tt, "Idle task")
	h.waitUntil(t, "task", func(s appstate.Snapshot) bool { return s.Task != nil })
	tt.Frame()
	mustLabel(t, tt, "派单 1")
	mustLabel(t, tt, "允许派单")
	h.a.sel = selChat
	tt.Frame()
	mustLabel(t, tt, "允许派单")
}

func TestDispatchesSessionWithoutTerminal(t *testing.T) {
	session := heyaapi.OwnerSession{ID: "1111111111111111", Repo: "heya", Agent: "codex", Host: "mac", State: "done", Since: at(-2)}
	api := &testAPI{sessions: heyaapi.SessionsResponse{Sessions: []heyaapi.OwnerSession{session}}}
	ended := at(-1)
	api.seatStatus.Dispatches = []heyaapi.Dispatch{
		{Owner: heyaapi.DispatchOwner{Kind: "session", Session: session.ID}, Seat: "session-worker", Repo: "heya", RO: true, State: "done", StartedAt: at(-3), EndedAt: &ended},
		{Owner: heyaapi.DispatchOwner{Kind: "session", Session: session.ID}, Seat: "live-worker", Repo: "heya", State: "running", StartedAt: at(-12)},
	}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.a.state.RefreshSessions(context.Background())
	h.waitUntil(t, "dispatches", func(s appstate.Snapshot) bool { return s.SeatStatus != nil })
	h.a.selectOwnerSession(session)
	tt := h.main(t)
	tt.Frame()
	mustLabel(t, tt, "派单 1")
	mustLabel(t, tt, "由 Codex 回答 · 允许派单")
}

// A friend's Heya draws no such line ( 细节普查).
func TestDispatchLineHiddenForFriends(t *testing.T) {
	friendEdition = true
	defer func() { friendEdition = false }()
	a := newAppWith(appstate.Deps{})
	tt := ui.NewTester(func(c *ui.Context) {
		kit.UsePalette(c)
		a.dispatchStatus(c, appstate.Snapshot{}, heyaapi.DispatchOwner{Kind: "main"})
	}, 600, 80)
	tt.Frame()
	if len(tt.Texts()) != 0 {
		t.Fatalf("a friend's Heya shows %q", tt.Texts())
	}
}
