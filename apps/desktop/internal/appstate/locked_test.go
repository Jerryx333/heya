package appstate

import (
	"context"
	"testing"
	"time"

	"heya/apps/desktop/internal/heyaapi"
)

// heya locked without its Heya account: the App shows Locked with why, asks again
// now and then, and connects once the lock lifts.
func TestLockedHeyaShowsLockedUntilItLifts(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	api := &fakeAPI{meStatus: "active", meLocked: "removed"}
	store := heyaapi.NewMemoryStore()
	key, _ := heyaapi.GenerateKey()
	der, _ := heyaapi.MarshalPrivateKey(key)
	if err := store.Save(heyaapi.Credentials{URL: "http://127.0.0.1:8790", DeviceID: "device", PrivateKey: der}); err != nil {
		t.Fatal(err)
	}
	state := New(Deps{Store: store, NewClient: func(string, *heyaapi.Signer) (API, error) { return api, nil }, PollInterval: 20 * time.Millisecond})
	state.Start(ctx)
	waitFor(t, ctx, state, "locked", func(s Snapshot) bool { return s.Connection == Locked && s.Note == "removed" })
	api.mu.Lock()
	api.meLocked = "offline"
	api.mu.Unlock()
	waitFor(t, ctx, state, "offline", func(s Snapshot) bool { return s.Connection == Locked && s.Note == "offline" })
	api.mu.Lock()
	api.meLocked = ""
	api.mu.Unlock()
	waitFor(t, ctx, state, "connected", func(s Snapshot) bool { return s.Connection == Connected })
}

// Dropped from its account, heya turns away Heya's own (roster-revoked) pairing with
// account-removed: Locked, not Revoked, so the friend sees the sign-in way back.
func TestRevokedPairingOfLockedHeyaShowsLocked(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	api := &fakeAPI{meStatus: "active", meErr: &heyaapi.Error{Status: 403, Code: "account-removed"}}
	store := heyaapi.NewMemoryStore()
	key, _ := heyaapi.GenerateKey()
	der, _ := heyaapi.MarshalPrivateKey(key)
	if err := store.Save(heyaapi.Credentials{URL: "http://127.0.0.1:8790", DeviceID: "device", PrivateKey: der}); err != nil {
		t.Fatal(err)
	}
	state := New(Deps{Store: store, NewClient: func(string, *heyaapi.Signer) (API, error) { return api, nil }, PollInterval: 20 * time.Millisecond})
	state.Start(ctx)
	waitFor(t, ctx, state, "locked", func(s Snapshot) bool { return s.Connection == Locked && s.Note == "removed" })
}
