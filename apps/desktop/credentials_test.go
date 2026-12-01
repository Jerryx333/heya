package main

import (
	"bytes"
	"errors"
	"os"
	"path/filepath"
	"testing"

	"heya/apps/desktop/internal/credfile"
	"heya/apps/desktop/internal/keychain"
	"heya/apps/desktop/internal/heyaapi"
)

// A keychain in memory: the tests never touch the login keychain.
type fakeKeychain struct {
	heyaapi.MemoryStore
	saveErr error
	// lose drops what is saved, as a keychain that says yes and keeps nothing.
	lose bool
	// loadErr fails reading back, after the save went in.
	loadErr error
}

func (k *fakeKeychain) Load() (heyaapi.Credentials, error) {
	if k.loadErr != nil {
		return heyaapi.Credentials{}, k.loadErr
	}
	return k.MemoryStore.Load()
}

func (k *fakeKeychain) Save(c heyaapi.Credentials) error {
	if k.saveErr != nil {
		return k.saveErr
	}
	if k.lose {
		return nil
	}
	return k.MemoryStore.Save(c)
}

type fakeItem struct {
	data    []byte
	saveErr error
	loadErr error
}

func (i *fakeItem) Load() ([]byte, error) {
	if i.loadErr != nil {
		return nil, i.loadErr
	}
	return i.data, nil
}
func (i *fakeItem) Save(b []byte) error {
	if i.saveErr != nil {
		return i.saveErr
	}
	i.data = append([]byte(nil), b...)
	return nil
}
func (i *fakeItem) Delete() error { i.data = nil; return nil }

func pairedCredentials(t *testing.T) heyaapi.Credentials {
	t.Helper()
	key, err := heyaapi.GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	der, err := heyaapi.MarshalPrivateKey(key)
	if err != nil {
		t.Fatal(err)
	}
	return heyaapi.Credentials{URL: "http://127.0.0.1:7777", DeviceID: "dev-1", PrivateKey: der, Route: "direct"}
}

// An ad-hoc version's credentials.json goes into the keychain whole, the
// same device and key, and the file is gone: the friend stays paired.
func TestMoveCredentialsKeepsTheDevice(t *testing.T) {
	dir := t.TempDir()
	file := credfile.New(dir)
	want := pairedCredentials(t)
	if err := file.Save(want); err != nil {
		t.Fatal(err)
	}
	kc := &fakeKeychain{}
	if err := moveCredentials(file, kc); err != nil {
		t.Fatal(err)
	}
	got, err := kc.Load()
	if err != nil {
		t.Fatal(err)
	}
	if got.DeviceID != want.DeviceID || got.URL != want.URL || !bytes.Equal(got.PrivateKey, want.PrivateKey) {
		t.Fatalf("keychain holds %v", got)
	}
	if _, err := os.Lstat(filepath.Join(dir, "credentials.json")); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("credentials.json is still there: %v", err)
	}
	// Moving again finds nothing and changes nothing.
	if err := moveCredentials(file, kc); err != nil {
		t.Fatal(err)
	}
	if again, _ := kc.Load(); again.DeviceID != want.DeviceID {
		t.Fatal("a second move lost the credentials")
	}
}

// When the keychain does not take them, or keeps something else, the file
// stays, to be used this time and moved the next.
func TestMoveCredentialsKeepsTheFileOnFailure(t *testing.T) {
	for name, kc := range map[string]*fakeKeychain{
		"refused": {saveErr: errors.New("keychain: add: user interaction is not allowed (OSStatus -25308)")},
		"lost":    {lose: true},
	} {
		t.Run(name, func(t *testing.T) {
			dir := t.TempDir()
			file := credfile.New(dir)
			if err := file.Save(pairedCredentials(t)); err != nil {
				t.Fatal(err)
			}
			if err := moveCredentials(file, kc); err == nil {
				t.Fatal("no error")
			}
			if _, err := file.Load(); err != nil {
				t.Fatalf("the file is gone: %v", err)
			}
		})
	}
}

// The cloud session moves the same way.
func TestMoveBlob(t *testing.T) {
	dir := t.TempDir()
	file := credfile.NewBlob(dir, "cloud.json")
	session := []byte(`{"account":"a","device":"d","key":"k"}`)
	if err := file.Save(session); err != nil {
		t.Fatal(err)
	}
	if err := moveBlob(file, &fakeItem{saveErr: errors.New("no")}); err == nil || !file.Exists() {
		t.Fatalf("refused: err %v, file there %v", err, file.Exists())
	}
	item := &fakeItem{}
	if err := moveBlob(file, item); err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(item.data, session) || file.Exists() {
		t.Fatalf("moved %q, file there %v", item.data, file.Exists())
	}
	if err := moveBlob(file, item); err != nil || !bytes.Equal(item.data, session) {
		t.Fatalf("nothing to move: %v, %q", err, item.data)
	}
}

// Where each build reads them, without touching the keychain: the owner's
// from the keychain; an ad-hoc friend build from the files; a Developer ID
// friend build from the keychain under names of its own, but from a file
// the keychain has not taken yet.
func TestCredentialStoreByBuild(t *testing.T) {
	t.Cleanup(func() { credentialsInFile, keychainPrefix = false, "" })
	home := t.TempDir()
	t.Setenv("HOME", home)
	dir := filepath.Join(home, ".config", "heya")
	if err := credfile.New(dir).Save(pairedCredentials(t)); err != nil {
		t.Fatal(err)
	}

	credentialsInFile, keychainPrefix = false, ""
	if _, ok := credentialStore().(*keychain.Store); !ok {
		t.Errorf("owner: %T", credentialStore())
	}
	if _, ok := cloudBlob().(*keychain.Item); !ok {
		t.Errorf("owner cloud: %T", cloudBlob())
	}

	credentialsInFile, keychainPrefix = true, ""
	if _, ok := credentialStore().(*credfile.Store); !ok {
		t.Errorf("ad hoc: %T", credentialStore())
	}
	if _, ok := cloudBlob().(*credfile.Blob); !ok {
		t.Errorf("ad hoc cloud: %T", cloudBlob())
	}

	credentialsInFile, keychainPrefix = false, "friend-"
	if _, ok := credentialStore().(fileFirst); !ok {
		t.Errorf("Developer ID, file not moved: %T", credentialStore())
	}
	if _, ok := cloudBlob().(*keychain.Item); !ok {
		t.Errorf("Developer ID, no cloud.json: %T", cloudBlob())
	}
	if err := os.Remove(filepath.Join(dir, "credentials.json")); err != nil {
		t.Fatal(err)
	}
	if _, ok := credentialStore().(*keychain.Store); !ok {
		t.Errorf("Developer ID, file moved: %T", credentialStore())
	}
	if err := credfile.NewBlob(dir, "cloud.json").Save([]byte("{}")); err != nil {
		t.Fatal(err)
	}
	if _, ok := cloudBlob().(blobFirst); !ok {
		t.Errorf("Developer ID, cloud.json not moved: %T", cloudBlob())
	}
}

// The owner's build and an ad-hoc one never move anything (and so never
// touch the keychain here).
func TestMoveCredentialFilesOnlyInDeveloperIDBuilds(t *testing.T) {
	t.Cleanup(func() { credentialsInFile, keychainPrefix = false, "" })
	home := t.TempDir()
	t.Setenv("HOME", home)
	dir := filepath.Join(home, ".config", "heya")
	if err := credfile.New(dir).Save(pairedCredentials(t)); err != nil {
		t.Fatal(err)
	}
	for _, build := range []struct {
		inFile bool
		prefix string
	}{{false, ""}, {true, ""}} {
		credentialsInFile, keychainPrefix = build.inFile, build.prefix
		if err := moveCredentialFiles(); err != nil {
			t.Fatal(err)
		}
		if !credfile.New(dir).Exists() {
			t.Fatalf("%+v moved the file", build)
		}
	}
}

// A copy the keychain took but would not give back is deleted again; and
// forgetting the pairing or signing out while the file is in use forgets
// the keychain's copy too: the next launch, without the file, must not
// find the old pairing or session in the keychain.
func TestFailedMoveThenUnpairDoesNotComeBack(t *testing.T) {
	dir := t.TempDir()
	file, blob := credfile.New(dir), credfile.NewBlob(dir, "cloud.json")
	if err := file.Save(pairedCredentials(t)); err != nil {
		t.Fatal(err)
	}
	if err := blob.Save([]byte(`{"account":"a"}`)); err != nil {
		t.Fatal(err)
	}
	kc := &fakeKeychain{loadErr: errors.New("keychain: read: unknown error (OSStatus -1)")}
	item := &fakeItem{loadErr: errors.New("keychain: read: unknown error (OSStatus -1)")}
	if err := moveCredentials(file, kc); err == nil {
		t.Fatal("no error")
	}
	if err := moveBlob(blob, item); err == nil {
		t.Fatal("no error")
	}
	kc.loadErr, item.loadErr = nil, nil
	if _, err := kc.Load(); !errors.Is(err, heyaapi.ErrNoCredentials) || item.data != nil {
		t.Fatalf("the keychain kept the copy: %v, %q", err, item.data)
	}

	// Saved, read back, but the file would not go: both hold it now.
	if err := kc.MemoryStore.Save(pairedCredentials(t)); err != nil {
		t.Fatal(err)
	}
	item.data = []byte(`{"account":"a"}`)
	// The friend unpairs and signs out, the files in use (fileFirst, blobFirst).
	if err := (fileFirst{file, kc}).Delete(); err != nil {
		t.Fatal(err)
	}
	if err := (blobFirst{blob, item}).Delete(); err != nil {
		t.Fatal(err)
	}
	// The next launch: nothing to move, and nothing in the keychain.
	if err := moveFilesTo(dir, kc, item, func(fn func() error) error { return fn() }); err != nil {
		t.Fatal(err)
	}
	if _, err := kc.Load(); !errors.Is(err, heyaapi.ErrNoCredentials) {
		t.Fatalf("the pairing came back: %v", err)
	}
	if item.data != nil {
		t.Fatalf("the session came back: %q", item.data)
	}
}

// A locked keychain is not asked: the files stay in use, each launch tries
// again without a dialog, and after maxMoveFailures launches no more.
func TestMoveGivesUpQuietly(t *testing.T) {
	dir := t.TempDir()
	file := credfile.New(dir)
	if err := file.Save(pairedCredentials(t)); err != nil {
		t.Fatal(err)
	}
	kc, item := &fakeKeychain{}, &fakeItem{}
	calls := 0
	locked := func(func() error) error { calls++; return errors.New("the login keychain is locked") }
	for i := 0; i < maxMoveFailures+2; i++ {
		_ = moveFilesTo(dir, kc, item, locked)
	}
	if calls != maxMoveFailures {
		t.Fatalf("tried %d times", calls)
	}
	if !file.Exists() {
		t.Fatal("the file is gone")
	}
	if _, err := kc.Load(); !errors.Is(err, heyaapi.ErrNoCredentials) {
		t.Fatal("the keychain was written")
	}

	// A move that works clears the count.
	dir = t.TempDir()
	file = credfile.New(dir)
	if err := file.Save(pairedCredentials(t)); err != nil {
		t.Fatal(err)
	}
	_ = moveFilesTo(dir, kc, item, locked)
	if err := moveFilesTo(dir, kc, item, func(fn func() error) error { return fn() }); err != nil {
		t.Fatal(err)
	}
	if file.Exists() {
		t.Fatal("not moved")
	}
	if _, err := os.Stat(filepath.Join(dir, "keychain-move.json")); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("the count stays: %v", err)
	}
}
