package appstate

import (
	"context"
	"sync/atomic"
	"testing"
	"time"

	"heya/apps/desktop/internal/heyaapi"
)

type teamCountingAPI struct {
	*sessionAPI
	teamReads atomic.Int32
	aiReads   atomic.Int32
}

func (f *teamCountingAPI) Team(context.Context) (heyaapi.Team, error) {
	f.teamReads.Add(1)
	return heyaapi.Team{}, nil
}
func (f *teamCountingAPI) AIs(context.Context) (heyaapi.AIs, error) {
	f.aiReads.Add(1)
	return heyaapi.AIs{}, nil
}
func (f *teamCountingAPI) ChangeTeam(context.Context, string, string, map[string]any) error {
	return nil
}
func (f *teamCountingAPI) DraftTeamRule(context.Context, string) (heyaapi.RuleDraft, error) {
	return heyaapi.RuleDraft{}, nil
}

func TestTeamRefreshesOnFrameAndWriteNotSessionPolling(t *testing.T) {
	api := &teamCountingAPI{sessionAPI: &sessionAPI{fakeAPI: &fakeAPI{}}}
	s := New(Deps{SessionsInterval: time.Millisecond})
	s.api = api
	s.setConnection(Connected, "")
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	done := make(chan struct{})
	go func() { defer close(done); s.pollSessions(ctx) }()
	eventually(t, "session polls", func() bool { api.muSession.Lock(); defer api.muSession.Unlock(); return api.calls >= 3 })
	cancel()
	<-done
	if api.teamReads.Load() != 0 || api.aiReads.Load() != 0 {
		t.Fatal("session polling read team")
	}
	ctx = context.Background()
	s.HandleFrame(ctx, "seat-status", []byte(`{"seats":[],"quota":[],"dispatch":{"off":false}}`))
	eventually(t, "frame refresh", func() bool { return api.teamReads.Load() == 1 && api.aiReads.Load() == 1 })
	if !s.ChangeTeam(ctx, "POST", "/app/team/offers/dismiss", map[string]any{"taskId": 42}) {
		t.Fatal("write failed")
	}
	if api.teamReads.Load() != 2 || api.aiReads.Load() != 2 {
		t.Fatal("write did not refresh team")
	}
}

// TestSettingsFrameRefreshesSettings: a settings frame whose count moved means
// a setting changed elsewhere (`heya team` from a task), so the team is
// read again; a repeated count (a reconnect) reads nothing.
func TestSettingsFrameRefreshesSettings(t *testing.T) {
	api := &teamCountingAPI{sessionAPI: &sessionAPI{fakeAPI: &fakeAPI{}}}
	s := New(Deps{})
	s.api = api
	s.setConnection(Connected, "")
	ctx := context.Background()
	s.HandleFrame(ctx, "settings", []byte(`{"rev":4}`))
	eventually(t, "settings refresh", func() bool { return api.teamReads.Load() == 1 && api.aiReads.Load() == 1 })
	s.HandleFrame(ctx, "settings", []byte(`{"rev":4}`))
	time.Sleep(50 * time.Millisecond)
	if api.teamReads.Load() != 1 {
		t.Fatalf("a repeated count read the team: %d", api.teamReads.Load())
	}
	s.HandleFrame(ctx, "settings", []byte(`not json`))
	time.Sleep(50 * time.Millisecond)
	if api.teamReads.Load() != 1 {
		t.Fatal("a bad frame read the team")
	}
}
