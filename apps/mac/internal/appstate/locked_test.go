package appstate

import (
	"context"
	"testing"
	"time"

	"pal/apps/mac/internal/palapi"
)

// pal locked without its Heya account: the App shows Locked with why, asks again
// now and then, and connects once the lock lifts.
func TestLockedPalShowsLockedUntilItLifts(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	api := &fakeAPI{meStatus: "active", meLocked: "removed"}
	store := palapi.NewMemoryStore()
	key, _ := palapi.GenerateKey()
	der, _ := palapi.MarshalPrivateKey(key)
	if err := store.Save(palapi.Credentials{URL: "http://127.0.0.1:8790", DeviceID: "device", PrivateKey: der}); err != nil {
		t.Fatal(err)
	}
	state := New(Deps{Store: store, NewClient: func(string, *palapi.Signer) (API, error) { return api, nil }, PollInterval: 20 * time.Millisecond})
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

// Dropped from its account, pal turns away Heya's own (roster-revoked) pairing with
// account-removed: Locked, not Revoked, so the friend sees the sign-in way back.
func TestRevokedPairingOfLockedPalShowsLocked(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	api := &fakeAPI{meStatus: "active", meErr: &palapi.Error{Status: 403, Code: "account-removed"}}
	store := palapi.NewMemoryStore()
	key, _ := palapi.GenerateKey()
	der, _ := palapi.MarshalPrivateKey(key)
	if err := store.Save(palapi.Credentials{URL: "http://127.0.0.1:8790", DeviceID: "device", PrivateKey: der}); err != nil {
		t.Fatal(err)
	}
	state := New(Deps{Store: store, NewClient: func(string, *palapi.Signer) (API, error) { return api, nil }, PollInterval: 20 * time.Millisecond})
	state.Start(ctx)
	waitFor(t, ctx, state, "locked", func(s Snapshot) bool { return s.Connection == Locked && s.Note == "removed" })
}
