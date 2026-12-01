package appstate

import (
	"context"
	"testing"
	"time"

	"heya/apps/desktop/internal/heyaapi"
)

type heldSessionAPI struct {
	*fakeAPI
	started  chan struct{}
	canceled chan struct{}
	release  chan struct{}
	finished chan struct{}
}

func (f *heldSessionAPI) SessionMessages(ctx context.Context, id, etag string) (heyaapi.SessionMessages, error) {
	if id == "first" {
		close(f.started)
		<-ctx.Done()
		close(f.canceled)
		<-f.release
		defer close(f.finished)
	}
	return heyaapi.SessionMessages{Messages: []heyaapi.SessionMessage{{Text: id}}}, nil
}

// Closing or switching a read-only session must cancel its reader; a late
// answer from the previous session must not replace the current messages.
func TestSessionReadSwitchCancelsPrevious(t *testing.T) {
	f := &heldSessionAPI{fakeAPI: &fakeAPI{}, started: make(chan struct{}), canceled: make(chan struct{}), release: make(chan struct{}), finished: make(chan struct{})}
	s := New(Deps{MessagesInterval: time.Hour})
	s.api = f
	defer s.ShowTerminal("")
	s.ShowTerminal("first")
	select {
	case <-f.started:
	case <-time.After(time.Second):
		t.Fatal("first read did not start")
	}
	s.ShowTerminal("second")
	select {
	case <-f.canceled:
	case <-time.After(time.Second):
		t.Fatal("previous read was not canceled")
	}
	eventually(t, "second conversation", func() bool {
		v := s.Snapshot().Terminal
		return v.ID == "second" && len(v.Messages) == 1 && v.Messages[0].Text == "second"
	})
	close(f.release)
	select {
	case <-f.finished:
	case <-time.After(time.Second):
		t.Fatal("late read did not finish")
	}
	if v := s.Snapshot().Terminal; v.ID != "second" || len(v.Messages) != 1 || v.Messages[0].Text != "second" {
		t.Fatalf("stale conversation landed: %+v", v)
	}
}
