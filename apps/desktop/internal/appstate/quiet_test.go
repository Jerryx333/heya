package appstate

import (
	"context"
	"encoding/json"
	"errors"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/locales"
)

// restartingAPI is a heya whose daemon restarts: its stream drops and comes
// back, and while it is down every read fails as a closed port would.
type restartingAPI struct {
	*fakeAPI
	up chan bool
}

func (f *restartingAPI) Events(ctx context.Context, h heyaapi.EventHandlers) error {
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case up := <-f.up:
			h.Connection(up)
			if up {
				// A new daemon's stream: hello, then the lists, as heya's pump sends them.
				h.Frame(heyaapi.StreamFrame{Name: "hello", Data: json.RawMessage(`{"watermark":0}`)})
				h.Frame(heyaapi.StreamFrame{Name: "tasks", Data: json.RawMessage(`{"tasks":[{"id":7,"title":"t","status":"running"}]}`)})
			}
		}
	}
}

// Closing a task while heya is down fails as a closed port would.
func (f *restartingAPI) CloseTask(context.Context, int64) (heyaapi.TaskMutation, error) {
	return heyaapi.TaskMutation{}, &heyaapi.TransportError{Err: errors.New("connect: connection refused")}
}

func (f *restartingAPI) down(down bool) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if down {
		f.taskErr = &heyaapi.TransportError{Err: errors.New("connect: connection refused")}
		f.historyErr = f.taskErr
	} else {
		f.taskErr, f.historyErr = nil, nil
	}
}

func (f *restartingAPI) setReport(text string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.task.Task.LatestReport = text
}

func restartingState(t *testing.T, quiet time.Duration) (*State, *restartingAPI, *atomic.Int32) {
	t.Helper()
	api := &restartingAPI{fakeAPI: &fakeAPI{meStatus: "active", tasks: []heyaapi.Task{{ID: 7, Title: "t", Status: "running"}},
		task: heyaapi.TaskDetail{Task: heyaapi.Task{ID: 7, Title: "t", Status: "running", LatestReport: "before"}}}, up: make(chan bool)}
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	store := heyaapi.NewMemoryStore()
	key, err := heyaapi.GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	der, err := heyaapi.MarshalPrivateKey(key)
	if err != nil {
		t.Fatal(err)
	}
	if err := store.Save(heyaapi.Credentials{URL: "http://127.0.0.1:8790", DeviceID: "device", PrivateKey: der}); err != nil {
		t.Fatal(err)
	}
	var changes atomic.Int32
	state := New(Deps{Store: store, NewClient: func(string, *heyaapi.Signer) (API, error) { return api, nil },
		PollInterval: time.Hour, SessionsInterval: time.Hour, QuietFor: quiet, OnChange: func() { changes.Add(1) }})
	state.Start(ctx)
	api.up <- true
	waitUntil(t, "connected", func() bool { return state.Snapshot().Connection == Connected })
	state.OpenTask(ctx, 7)
	waitUntil(t, "task open", func() bool { return state.Snapshot().Task.Task.LatestReport == "before" })
	return state, api, &changes
}

func waitUntil(t *testing.T, what string, ok func() bool) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for !ok() {
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for %s", what)
		}
		time.Sleep(2 * time.Millisecond)
	}
}

// The task page open, the daemon restarts in a few seconds: Heya stays online,
// shows no "can't reach", keeps the page, and reads the task again once back.
func TestShortDropStaysQuietAndTheTaskPageCatchesUp(t *testing.T) {
	state, api, _ := restartingState(t, 2*time.Second)
	events := len(state.Snapshot().Events)
	api.down(true)
	api.up <- false
	// A read while it is down, as a frame or a click on the list would make one.
	state.RefreshTask(context.Background(), 7)
	var seen sync.Map
	watch := func() {
		snapshot := state.Snapshot()
		seen.Store(snapshot.Connection, true)
		if snapshot.TaskError != "" || snapshot.HistoryError != "" {
			t.Fatalf("an error showed in a short drop: %q %q", snapshot.TaskError, snapshot.HistoryError)
		}
		if snapshot.Task.Task.ID != 7 || len(snapshot.Events) != events {
			t.Fatalf("the page was cleared: %+v", snapshot.Task.Task)
		}
	}
	for i := 0; i < 50; i++ {
		watch()
		time.Sleep(10 * time.Millisecond)
	}
	if _, ok := seen.Load(Reconnecting); ok {
		t.Fatal("showed Reconnecting in a short drop")
	}
	if state.online() {
		t.Fatal("the drop was not noticed underneath")
	}
	api.setReport("after")
	api.down(false)
	api.up <- true
	waitUntil(t, "the task page read again", func() bool { return state.Snapshot().Task.Task.LatestReport == "after" })
	watch()
	if state.Snapshot().Connection != Connected {
		t.Fatal("not back online")
	}
}

// Down longer than the quiet window: it shows as before, by itself, without another change.
func TestLongDropShowsReconnectingAndTheError(t *testing.T) {
	state, api, changes := restartingState(t, 150*time.Millisecond)
	api.down(true)
	api.up <- false
	state.RefreshTask(context.Background(), 7)
	if snapshot := state.Snapshot(); snapshot.Connection != Connected || snapshot.TaskError != "" {
		t.Fatalf("not quiet at first: %v %q", snapshot.Connection, snapshot.TaskError)
	}
	before := changes.Load()
	waitUntil(t, "the quiet window to end", func() bool { return state.Snapshot().Connection == Reconnecting })
	if changes.Load() == before {
		t.Fatal("no redraw when the quiet window ended")
	}
	if got := state.Snapshot().TaskError; got != locales.ActionUnreachable() {
		t.Fatalf("task error %q, want %q", got, locales.ActionUnreachable())
	}
	if connectionLabel := state.Snapshot().Connection.Label(); connectionLabel != locales.ConnectionReconnecting() {
		t.Fatalf("label %q", connectionLabel)
	}
	api.down(false)
	api.up <- true
	waitUntil(t, "back online without the error", func() bool {
		snapshot := state.Snapshot()
		return snapshot.Connection == Connected && snapshot.TaskError == ""
	})
}

// What the owner clicked still says it failed, quiet or not.
func TestQuietDropStillReportsWhatTheOwnerDid(t *testing.T) {
	state, api, _ := restartingState(t, 2*time.Second)
	api.up <- false
	_ = state.CloseTask(context.Background(), 7)
	if got := state.Snapshot().TaskError; got != locales.ActionUnreachable() {
		t.Fatalf("task error %q, want %q", got, locales.ActionUnreachable())
	}
}

// 503 "starting" from a daemon just started is quiet too; other answers are not.
func TestOnlyUnreachableLoadsAreQuiet(t *testing.T) {
	for _, c := range []struct {
		value string
		quiet bool
	}{
		{loadError(&heyaapi.TransportError{Err: errors.New("x")}), true},
		{loadError(context.DeadlineExceeded), true},
		{loadError(&heyaapi.Error{Status: 503, Code: "starting"}), true},
		{loadError(&heyaapi.Error{Status: 503, Code: "busy"}), false},
		{loadError(&heyaapi.Error{Status: 500, Code: "internal"}), false},
		{keepError("describe", &heyaapi.TransportError{Err: errors.New("x")}), false},
		{"plain words", false},
	} {
		if got := unreachableLoad(c.value); got != c.quiet {
			t.Errorf("%q: quiet %v, want %v", c.value, got, c.quiet)
		}
	}
}

// heya slow under load, the stream still up: a read that timed out says nothing at
// first, and says it once the quiet window passed without a read that worked.
func TestSlowReadOnlineIsQuietThenShows(t *testing.T) {
	state, api, _ := restartingState(t, 150*time.Millisecond)
	api.mu.Lock()
	api.taskErr = context.DeadlineExceeded
	api.mu.Unlock()
	state.RefreshTask(context.Background(), 7)
	if snapshot := state.Snapshot(); snapshot.Connection != Connected || snapshot.TaskError != "" {
		t.Fatalf("not quiet at first: %v %q", snapshot.Connection, snapshot.TaskError)
	}
	waitUntil(t, "the error after the quiet window", func() bool { return state.Snapshot().TaskError == locales.ActionUnreachable() })
}

// Reads failing again and again do not keep the error hidden: past the quiet window
// from the first failure it shows, and one read failing does not hide another's.
func TestRepeatedFailuresDoNotExtendTheQuiet(t *testing.T) {
	state, api, _ := restartingState(t, 150*time.Millisecond)
	api.mu.Lock()
	api.taskErr = context.DeadlineExceeded
	api.mu.Unlock()
	start := time.Now()
	for time.Since(start) < 600*time.Millisecond {
		state.RefreshTask(context.Background(), 7)
		time.Sleep(40 * time.Millisecond)
	}
	if got := state.Snapshot().TaskError; got != locales.ActionUnreachable() {
		t.Fatalf("still hidden after failing for 600ms: %q", got)
	}
	// The history failing now does not hide the task's error again.
	api.mu.Lock()
	api.historyErr = context.DeadlineExceeded
	api.mu.Unlock()
	state.LoadLatest(context.Background())
	if got := state.Snapshot().TaskError; got != locales.ActionUnreachable() {
		t.Fatalf("the history's failure hid the task's error: %q", got)
	}
}
