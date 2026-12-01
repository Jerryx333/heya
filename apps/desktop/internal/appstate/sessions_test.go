package appstate

import (
	"context"
	"heya/apps/desktop/internal/heyaapi"
	"sync"
	"testing"
	"time"
)

type sessionAPI struct {
	*fakeAPI
	muSession sync.Mutex
	calls     int
}

func (f *sessionAPI) Sessions(ctx context.Context) (heyaapi.SessionsResponse, error) {
	f.muSession.Lock()
	f.calls++
	f.muSession.Unlock()
	return heyaapi.SessionsResponse{Sessions: []heyaapi.OwnerSession{{ID: "0123456789abcdef", State: "waiting"}}}, nil
}

type listAPI struct {
	*fakeAPI
	list []heyaapi.OwnerSession
}

func (f *listAPI) Sessions(context.Context) (heyaapi.SessionsResponse, error) {
	return heyaapi.SessionsResponse{Sessions: f.list}, nil
}

// TestFinishedSessionsNotify: a turn that ends between two lists notifies
// once; the first list, a seen one and an old one coming back do not.
func TestFinishedSessionsNotify(t *testing.T) {
	clock := time.UnixMilli(1_000_000)
	var got []string
	api := &listAPI{fakeAPI: &fakeAPI{}}
	s := New(Deps{Now: func() time.Time { return clock }, NotifyDone: func(session heyaapi.OwnerSession) { got = append(got, session.ID) }})
	s.api = api
	read := func(list ...heyaapi.OwnerSession) []string {
		got = nil
		api.list = list
		s.RefreshSessions(context.Background())
		clock = clock.Add(15 * time.Second)
		return got
	}
	if n := read(heyaapi.OwnerSession{ID: "a", State: "done", Since: 900_000}); len(n) != 0 {
		t.Fatalf("the first list notified: %v", n)
	}
	working := heyaapi.OwnerSession{ID: "b", State: "working", Since: 1_000_000}
	if n := read(heyaapi.OwnerSession{ID: "a", State: "done", Since: 900_000}, working); len(n) != 0 {
		t.Fatalf("nothing finished: %v", n)
	}
	done := heyaapi.OwnerSession{ID: "b", State: "done", Since: 1_020_000}
	if n := read(heyaapi.OwnerSession{ID: "a", State: "done", Since: 900_000}, done); len(n) != 1 || n[0] != "b" {
		t.Fatalf("b finished: %v", n)
	}
	if n := read(done); len(n) != 0 {
		t.Fatalf("the same turn again: %v", n)
	}
	// Another turn of a, seen at once (it is open), notifies nothing; a new
	// session already done, from after the last list, does; an old one from
	// a Mac answering again does not.
	if n := read(heyaapi.OwnerSession{ID: "a", State: "done", Since: 1_040_000, Seen: true}, done,
		heyaapi.OwnerSession{ID: "c", State: "done", Since: 1_050_000}, heyaapi.OwnerSession{ID: "old", State: "done", Since: 10_000}); len(n) != 1 || n[0] != "c" {
		t.Fatalf("c finished: %v", n)
	}
}

func eventually(t *testing.T, what string, ok func() bool) {
	t.Helper()
	deadline := time.After(2 * time.Second)
	for !ok() {
		select {
		case <-deadline:
			t.Fatal(what)
		default:
			time.Sleep(time.Millisecond)
		}
	}
}

type goneAPI struct {
	*fakeAPI
	mu    sync.Mutex
	reads int
}

func (f *goneAPI) SessionMessages(context.Context, string, string) (heyaapi.SessionMessages, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.reads++
	return heyaapi.SessionMessages{}, &heyaapi.Error{Status: 404, Code: "not-found"}
}

// TestGoneSessionReadOnce: a conversation heya answers 404 for, a session it
// no longer knows, is asked for once, not at every interval.
func TestGoneSessionReadOnce(t *testing.T) {
	api := &goneAPI{fakeAPI: &fakeAPI{}}
	s := New(Deps{MessagesInterval: time.Millisecond})
	s.api = api
	s.ShowTerminal("0123456789abcdef")
	defer s.ShowTerminal("")
	eventually(t, "never read", func() bool { return s.Snapshot().Terminal.MessagesLoaded })
	time.Sleep(30 * time.Millisecond)
	api.mu.Lock()
	defer api.mu.Unlock()
	if api.reads != 1 {
		t.Fatalf("read %d times", api.reads)
	}
	if got := s.Snapshot().Terminal.MessagesUnavailable; got == "" || got == "local-only" {
		t.Fatalf("unavailable %q", got)
	}
}

type pushAPI struct {
	*fakeAPI
	mu       sync.Mutex
	sessions int
	seats    int
}

func (f *pushAPI) Sessions(context.Context) (heyaapi.SessionsResponse, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.sessions++
	return heyaapi.SessionsResponse{}, nil
}
func (f *pushAPI) SeatStatus(context.Context) (heyaapi.SeatStatusResponse, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.seats++
	return heyaapi.SeatStatusResponse{}, nil
}
func (f *pushAPI) counts() (int, int) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.sessions, f.seats
}

// TestPushedListsStopPolling: once the stream sent a sessions (seat-status)
// frame, that list is no longer polled; a new stream (an older heya, maybe)
// polls both again until its own frames come.

// TestSessionsFrameIsAList: a sessions frame is taken as a list read
// just before it came: finished turns notify, the first list does not, and
// a session closed here stays hidden.
func TestSessionsFrameIsAList(t *testing.T) {
	clock := time.UnixMilli(1_000_000)
	var got []string
	s := New(Deps{Now: func() time.Time { return clock }, NotifyDone: func(session heyaapi.OwnerSession) { got = append(got, session.ID) }})
	s.api = &fakeAPI{}
	frame := func(json string) []string {
		got = nil
		s.HandleFrame(context.Background(), "sessions", []byte(json))
		clock = clock.Add(15 * time.Second)
		return got
	}
	if n := frame(`{"sessions":[{"id":"a","state":"working","since":900000},{"id":"c","state":"done","since":5}],"unreachable":[]}`); len(n) != 0 {
		t.Fatalf("the first list notified: %v", n)
	}
	if ids := s.Snapshot().OwnerSessions; len(ids) != 2 || ids[0].ID != "a" {
		t.Fatalf("listed sessions lost: %+v", ids)
	}
	// b was not listed and finished a moment before the frame came: it counts.
	if n := frame(`{"sessions":[{"id":"a","state":"done","since":1010000},{"id":"b","state":"done","since":1013000}],"unreachable":[]}`); len(n) != 2 {
		t.Fatalf("finished turns: %v", n)
	}
	if n := frame(`{"sessions":[{"id":"a","state":"done","since":1010000}],"unreachable":[]}`); len(n) != 0 {
		t.Fatalf("the same turn again: %v", n)
	}
	if n := frame(`not json`); len(n) != 0 || len(s.Snapshot().OwnerSessions) != 1 {
		t.Fatal("a broken frame changed the list")
	}
}

type etagAPI struct {
	*fakeAPI
	mu    sync.Mutex
	asked []string
	tag   string
	text  string
}

func (f *etagAPI) SessionMessages(_ context.Context, _ string, etag string) (heyaapi.SessionMessages, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.asked = append(f.asked, etag)
	if etag != "" && etag == f.tag {
		return heyaapi.SessionMessages{ETag: etag, NotModified: true}, nil
	}
	return heyaapi.SessionMessages{Messages: []heyaapi.SessionMessage{{Seq: 1, Role: "owner", Text: f.text}}, ETag: f.tag}, nil
}
func (f *etagAPI) set(tag, text string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.tag, f.text = tag, text
}
func (f *etagAPI) log() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]string(nil), f.asked...)
}

// TestMessagesETag: the open conversation is read with its ETag; a 304
// changes nothing and draws nothing; a new stream (a reconnect) or a new
// session reads it whole again.
func TestMessagesETag(t *testing.T) {
	api := &etagAPI{fakeAPI: &fakeAPI{}, tag: `"t1"`, text: "one"}
	var mu sync.Mutex
	draws := 0
	s := New(Deps{MessagesInterval: time.Millisecond, OnChange: func() { mu.Lock(); draws++; mu.Unlock() }})
	drawn := func() int { mu.Lock(); defer mu.Unlock(); return draws }
	s.api = api
	s.ShowTerminal("0123456789abcdef")
	defer s.ShowTerminal("")
	eventually(t, "never read", func() bool { return s.Snapshot().Terminal.MessagesLoaded })
	eventually(t, "no 304s", func() bool { return len(api.log()) >= 5 })
	before := drawn()
	time.Sleep(20 * time.Millisecond)
	if drawn() != before {
		t.Fatalf("drawn again on 304s: %d then %d", before, drawn())
	}
	if got := s.Snapshot().Terminal.Messages; len(got) != 1 || got[0].Text != "one" {
		t.Fatalf("messages after 304s: %+v", got)
	}
	asked := api.log()
	if asked[0] != "" || asked[1] != `"t1"` || asked[len(asked)-1] != `"t1"` {
		t.Fatalf("asked with %q", asked)
	}
	api.set(`"t2"`, "two")
	eventually(t, "change not read", func() bool { got := s.Snapshot().Terminal.Messages; return len(got) == 1 && got[0].Text == "two" })
	eventually(t, "new tag not sent", func() bool { a := api.log(); return a[len(a)-1] == `"t2"` })
	// A reconnect: read whole once, then 304s again.
	n := len(api.log())
	s.streamOpened()
	eventually(t, "not read whole after a reconnect", func() bool {
		for _, tag := range api.log()[n:] {
			if tag == "" {
				return true
			}
		}
		return false
	})
	// Another session: whole, not with this one's tag.
	n = len(api.log())
	s.ShowTerminal("1111111111111111")
	eventually(t, "other session", func() bool { return len(api.log()) > n+1 })
	found := false
	for _, tag := range api.log()[n:] {
		if tag == "" {
			found = true
			break
		}
	}
	if !found {
		t.Fatalf("another session read with a tag: %q", api.log()[n:])
	}
}

func TestSessionsPollOnlyWhileConnected(t *testing.T) {
	api := &sessionAPI{fakeAPI: &fakeAPI{}}
	s := New(Deps{SessionsInterval: 5 * time.Millisecond})
	s.api = api
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	s.setConnection(Connected, "")
	go s.pollSessions(ctx)
	deadline := time.After(time.Second)
	for s.Snapshot().PendingCount != 1 {
		select {
		case <-deadline:
			t.Fatal("no sessions")
		default:
			time.Sleep(time.Millisecond)
		}
	}
	s.setConnection(Reconnecting, "")
	// Allow an already-started request to settle.
	time.Sleep(10 * time.Millisecond)
	api.muSession.Lock()
	calls := api.calls
	api.muSession.Unlock()
	time.Sleep(20 * time.Millisecond)
	api.muSession.Lock()
	defer api.muSession.Unlock()
	if api.calls != calls {
		t.Fatal("polled while offline")
	}
}

func TestPushedListsStopPolling(t *testing.T) {
	api := &pushAPI{fakeAPI: &fakeAPI{}}
	s := New(Deps{SessionsInterval: 2 * time.Millisecond})
	s.api = api
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	s.setConnection(Connected, "")
	s.streamOpened()
	go s.pollSessions(ctx)
	eventually(t, "no polling", func() bool { a, b := api.counts(); return a >= 2 && b >= 2 })
	s.HandleFrame(ctx, "sessions", []byte(`{"sessions":[{"id":"0123456789abcdef","state":"working","since":1}],"unreachable":["mac-b"]}`))
	if got := s.Snapshot(); len(got.OwnerSessions) != 1 || got.OwnerSessions[0].State != "working" || !got.SessionsLoaded {
		t.Fatalf("frame not applied: %+v", got.OwnerSessions)
	}
	time.Sleep(10 * time.Millisecond) // a read already started settles
	sessions, seats := api.counts()
	eventually(t, "seat status no longer polled", func() bool { _, b := api.counts(); return b > seats+2 })
	if a, _ := api.counts(); a != sessions {
		t.Fatalf("sessions polled after a frame: %d then %d", sessions, a)
	}
	s.HandleFrame(ctx, "seat-status", []byte(`{"dispatches":[],"dispatchToday":[],"seats":[{"name":"codex","state":"working"}],"dispatch":{"off":false,"until":null},"quota":[]}`))
	if got := s.Snapshot().SeatStatus; got == nil || len(got.Seats) != 1 || got.Seats[0].State != "working" {
		t.Fatalf("seat-status frame not applied: %+v", got)
	}
	time.Sleep(10 * time.Millisecond)
	sessions, seats = api.counts()
	time.Sleep(20 * time.Millisecond)
	if a, b := api.counts(); a != sessions || b != seats {
		t.Fatalf("polled after both frames: %d,%d then %d,%d", sessions, seats, a, b)
	}
	s.streamOpened()
	eventually(t, "a new stream does not poll again", func() bool { a, b := api.counts(); return a > sessions && b > seats })
}
