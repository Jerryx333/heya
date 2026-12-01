package appstate

import (
	"context"
	"heya/apps/desktop/internal/heyaapi"
	"testing"
)

func TestDispatchesRefreshWithoutSeats(t *testing.T) {
	api := &fakeAPI{}
	api.seatStatus.Dispatches = []heyaapi.Dispatch{{Owner: heyaapi.DispatchOwner{Kind: "task", Task: 47}, State: "running", Seat: "codex"}}
	s := New(Deps{Store: heyaapi.NewMemoryStore()})
	s.api = api
	s.RefreshSeatStatus(context.Background())
	first := s.Snapshot().SeatStatus
	if first == nil || len(first.Dispatches) != 1 || len(first.Seats) != 0 {
		t.Fatal(first)
	}
	api.seatStatus.Dispatches = []heyaapi.Dispatch{{Owner: heyaapi.DispatchOwner{Kind: "task", Task: 47}, State: "done", Seat: "codex"}}
	s.RefreshSeatStatus(context.Background())
	if got := s.Snapshot().SeatStatus.Dispatches[0].State; got != "done" {
		t.Fatal(got)
	}
	if first.Dispatches[0].State != "running" {
		t.Fatal("old snapshot changed")
	}
}
