package appstate

import (
	"context"
	"testing"

	"heya/apps/desktop/internal/heyaapi"
)

// agentsPauseAPI answers the catalog write like the backend: an agent pause
// stops its source, and /api/seats/status then lists the seat as disabled.
type agentsPauseAPI struct {
	*fakeAPI
}

func (f *agentsPauseAPI) Agents(context.Context) (heyaapi.AgentsPage, error) {
	return heyaapi.AgentsPage{Rev: "rev"}, nil
}

func (f *agentsPauseAPI) ChangeAgents(_ context.Context, change heyaapi.AgentsChange) (heyaapi.AgentsPage, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	for _, pause := range change.Pauses {
		if pause.Target != "agent:raccoon" {
			continue
		}
		for i := range f.seatStatus.Seats {
			if f.seatStatus.Seats[i].Name == "raccoon" {
				f.seatStatus.Seats[i].Disabled = pause.Paused
			}
		}
	}
	return heyaapi.AgentsPage{Rev: "rev"}, nil
}

// TestChangeAgentsPauseRefreshesSeatStatus: a successful catalog pause reads
// /api/seats/status before the write is done, so the page shows the stopped
// seat without waiting for a frame or a later team refresh.
func TestChangeAgentsPauseRefreshesSeatStatus(t *testing.T) {
	api := &agentsPauseAPI{fakeAPI: &fakeAPI{seatStatus: heyaapi.SeatStatusResponse{Seats: []heyaapi.SeatStatus{
		{Name: "raccoon", State: "idle", Switchable: true},
		{Name: "codex", State: "working", Switchable: true},
	}}}}
	state := New(Deps{})
	state.api = api
	ok := state.ChangeAgents(context.Background(), heyaapi.AgentsChange{
		Pauses: []heyaapi.AgentPause{{Target: "agent:raccoon", Paused: true}},
	})
	if !ok {
		t.Fatal("ChangeAgents failed")
	}
	status := state.Snapshot().SeatStatus
	if status == nil {
		t.Fatal("seat status was not read after the pause")
	}
	for _, seat := range status.Seats {
		if seat.Name == "raccoon" && !seat.Disabled {
			t.Fatalf("raccoon is still on: %+v", status.Seats)
		}
	}
}
