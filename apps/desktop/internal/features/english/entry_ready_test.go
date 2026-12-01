package english

import (
	"testing"
	"time"

	"heya/apps/desktop/internal/heyaapi"
)

// The first entry card waits for its parts so it comes in whole:
// the session, packs, builds and companions, or 1.5 s.
func TestEntryComesInWhole(t *testing.T) {
	now := time.Date(2026, 11, 12, 9, 0, 0, 0, time.UTC)
	f := &fake{answer: func(method, path string, _ []byte) ([]byte, error) {
		switch path {
		case "/api/session":
			return []byte(`{"version":1,"today":{"typed":0,"seconds":0,"streak":1}}`), nil
		case "/api/packs":
			return []byte(`{"packs":[],"current":null}`), nil
		}
		return nil, &heyaapi.Error{Status: 404, Code: "not-found"}
	}}
	m := quiet(f, func() time.Time { return now })
	m.hold()
	if m.EntryReady() {
		t.Fatal("drawn before anything answered")
	}
	m.LoadEntry()
	for _, call := range f.calls {
		if call != "GET /api/session" && call != "GET /api/packs" {
			t.Fatalf("unexpected entry request: %s", call)
		}
	}
	if m.Today == nil || m.Today.Streak != 1 || m.EntryReady() {
		t.Fatal("drawn before the companions and the builds answered", m.Today)
	}
	m.RefreshCircle() // 404: the companions answered, with nothing
	if m.EntryReady() {
		t.Fatal("drawn before the builds answered")
	}
	m.RefreshBuilds()
	if !m.EntryReady() {
		t.Fatal("not drawn once all answered")
	}
}

func TestEntryHoldRunsOut(t *testing.T) {
	now := time.Date(2026, 11, 12, 9, 0, 0, 0, time.UTC)
	f := serve(`{}`)
	m := quiet(f, func() time.Time { return now })
	m.hold()
	m.LoadEntry()
	if m.EntryReady() {
		t.Fatal("drawn before the hold ran out")
	}
	now = now.Add(firstHold)
	if !m.EntryReady() {
		t.Fatal("still held after 1.5 s")
	}
	now = now.Add(-time.Hour) // once drawn it stays
	if !m.EntryReady() {
		t.Fatal("hidden again")
	}
}
