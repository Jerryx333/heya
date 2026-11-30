package appstate

import (
	"context"
	"testing"

	"pal/apps/mac/internal/palapi"
)

// agentsPauseAPI answers the catalog write like the backend: an agent pause
// stops its source, and /api/seats/status then lists the seat as disabled.
type agentsPauseAPI struct {
	*fakeAPI
}

func (f *agentsPauseAPI) Agents(context.Context) (palapi.AgentsPage, error) {
	return palapi.AgentsPage{Rev: "rev"}, nil
}

func (f *agentsPauseAPI) ChangeAgents(_ context.Context, change palapi.AgentsChange) (palapi.AgentsPage, error) {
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
	return palapi.AgentsPage{Rev: "rev"}, nil
}

// TestChangeAgentsPauseRefreshesSeatStatus: a successful catalog pause reads
// /api/seats/status before the write is done, so the page shows the stopped
// seat without waiting for a frame or a later team refresh.
func TestChangeAgentsPauseRefreshesSeatStatus(t *testing.T) {
	api := &agentsPauseAPI{fakeAPI: &fakeAPI{seatStatus: palapi.SeatStatusResponse{Seats: []palapi.SeatStatus{
		{Name: "raccoon", State: "idle", Switchable: true},
		{Name: "codex", State: "working", Switchable: true},
	}}}}
	state := New(Deps{})
	state.api = api
	ok := state.ChangeAgents(context.Background(), palapi.AgentsChange{
		Pauses: []palapi.AgentPause{{Target: "agent:raccoon", Paused: true}},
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
