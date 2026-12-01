package appstate

import (
	"context"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/locales"
	"testing"
	"time"
)

type incompatibleAPI struct{ *fakeAPI }

func (f *incompatibleAPI) CheckAPIVersion(context.Context) error {
	return &heyaapi.Error{Status: 426, Code: "backend-too-old"}
}
func TestOldBackendDoesNotLoadPages(t *testing.T) {
	api := &incompatibleAPI{&fakeAPI{meStatus: "active"}}
	s := New(Deps{})
	s.api = api
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { s.run(ctx); close(done) }()
	defer func() { cancel(); <-done }()
	deadline := time.Now().Add(time.Second)
	for time.Now().Before(deadline) {
		view := s.Snapshot()
		if view.Connection == Incompatible {
			api.mu.Lock()
			reads := api.pendingGet
			api.mu.Unlock()
			if reads != 0 {
				t.Fatalf("loaded %d pages before agreement", reads)
			}
			if view.Note != locales.AgentsOldBackend() {
				t.Fatal("missing update hint")
			}
			if s.currentAPI() != nil {
				t.Fatal("refused API remains usable")
			}
			return
		}
		time.Sleep(time.Millisecond)
	}
	t.Fatal("version refusal did not become visible")
}

func TestVersionRefusalIsNeverQuiet(t *testing.T) {
	s := New(Deps{})
	s.setConnection(Connected, "")
	s.setConnection(Reconnecting, "")
	err := &heyaapi.Error{Status: 426, Code: "backend-too-old"}
	s.setConnection(connectionForError(err), keepError("describe", err))
	view := s.Snapshot()
	if view.Connection != Incompatible || view.Note != locales.AgentsOldBackend() {
		t.Fatalf("version refusal hidden: %+v", view)
	}
}

func TestTemporaryFailureCannotUnlockRejectedVersion(t *testing.T) {
	api := &fakeAPI{meStatus: "active"}
	s := New(Deps{})
	s.api = api
	s.setConnection(Incompatible, "")
	s.setConnection(connectionForError(&heyaapi.Error{Status: 503, Code: "busy"}), "")
	if s.currentAPI() != nil {
		t.Fatal("temporary failure unlocked rejected API")
	}
	if _, err := s.CreateTask(context.Background(), heyaapi.CreateTaskRequest{Prompt: "hello"}); err == nil {
		t.Fatal("task creation was allowed")
	}
	if len(api.createCalls) != 0 {
		t.Fatal("sent request to rejected backend")
	}
	if err := s.checkAPIVersion(context.Background(), api); err != nil {
		t.Fatal(err)
	}
	if s.currentAPI() == nil {
		t.Fatal("successful agreement did not restore API")
	}
}

func TestObsoleteVersionCheckCannotUnlockCurrentAPI(t *testing.T) {
	old, current := &fakeAPI{}, &fakeAPI{}
	s := New(Deps{})
	s.api = current
	s.setConnection(Incompatible, "")
	if err := s.checkAPIVersion(context.Background(), old); err != nil {
		t.Fatal(err)
	}
	if s.currentAPI() != nil {
		t.Fatal("obsolete connection unlocked current API")
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if err := s.checkAPIVersion(ctx, current); err != nil {
		t.Fatal(err)
	}
	if s.currentAPI() != nil {
		t.Fatal("cancelled check unlocked current API")
	}
}

// A backend newer than this App says to update the App, not 「已停用」.
func TestNewerBackendSaysUpdateTheApp(t *testing.T) {
	err := &heyaapi.Error{Status: 426, Code: "api-incompatible"}
	if got := describe(err); got != locales.AgentsOldApp() {
		t.Fatalf("describe = %q", got)
	}
	if got := Incompatible.Label(); got != locales.ConnectionNeedsUpdate() {
		t.Fatalf("label = %q", got)
	}
}

type countingMessages struct {
	*fakeAPI
	reads chan struct{}
}

func (f *countingMessages) SessionMessages(context.Context, string, string) (heyaapi.SessionMessages, error) {
	select {
	case f.reads <- struct{}{}:
	default:
	}
	return heyaapi.SessionMessages{Messages: []heyaapi.SessionMessage{{Role: "agent", Text: "hi"}}}, nil
}

// The open session reads again once the backend is agreed on after a refusal,
// keeping what it showed meanwhile.
func TestOpenSessionReadsAgainAfterVersionAgreed(t *testing.T) {
	api := &countingMessages{&fakeAPI{meStatus: "active"}, make(chan struct{}, 1)}
	s := New(Deps{MessagesInterval: time.Hour})
	s.api = api
	s.setConnection(Incompatible, "")
	s.ShowTerminal("2222222222222222")
	select {
	case <-api.reads:
		t.Fatal("read a session from a refused backend")
	case <-time.After(50 * time.Millisecond):
	}
	if err := s.checkAPIVersion(context.Background(), api); err != nil {
		t.Fatal(err)
	}
	select {
	case <-api.reads:
	case <-time.After(time.Second):
		t.Fatal("the open session did not read again")
	}
	if s.Snapshot().Terminal.ID != "2222222222222222" {
		t.Fatal("the open session was dropped")
	}
}
