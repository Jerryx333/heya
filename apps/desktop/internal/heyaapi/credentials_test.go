package heyaapi

import (
	"bytes"
	"errors"
	"testing"
)

func TestMemoryStore(t *testing.T) {
	store := NewMemoryStore()
	if _, err := store.Load(); !errors.Is(err, ErrNoCredentials) {
		t.Fatalf("empty store: %v", err)
	}
	key, err := GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	der, err := MarshalPrivateKey(key)
	if err != nil {
		t.Fatal(err)
	}
	want := Credentials{URL: "http://127.0.0.1:8790", DeviceID: "device-id", PrivateKey: der,
		Access: &AccessToken{ID: "access-id", Secret: "access-secret"}}
	if err := store.Save(want); err != nil {
		t.Fatal(err)
	}
	got, err := store.Load()
	if err != nil {
		t.Fatal(err)
	}
	if got.URL != want.URL || got.DeviceID != want.DeviceID || !bytes.Equal(got.PrivateKey, der) {
		t.Errorf("loaded %+v", got)
	}
	if got.Access == nil || *got.Access != *want.Access {
		t.Errorf("access %+v", got.Access)
	}
	// A caller's edits do not reach the store.
	got.PrivateKey[0] ^= 0xff
	got.Access.Secret = "changed"
	again, err := store.Load()
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(again.PrivateKey, der) || again.Access.Secret != "access-secret" {
		t.Error("the store handed out its own slices")
	}
	signer, err := again.Signer()
	if err != nil {
		t.Fatal(err)
	}
	if signer.DeviceID != "device-id" || signer.Access == nil || signer.Access.Secret != "access-secret" {
		t.Errorf("signer %+v", signer)
	}
	if err := store.Delete(); err != nil {
		t.Fatal(err)
	}
	if _, err := store.Load(); !errors.Is(err, ErrNoCredentials) {
		t.Errorf("after delete: %v", err)
	}
}
