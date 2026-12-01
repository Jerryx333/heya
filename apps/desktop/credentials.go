package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"heya/apps/desktop/internal/flavor"
	"path/filepath"
	"runtime"

	"heya/apps/desktop/internal/cloud"
	"heya/apps/desktop/internal/credfile"
	"heya/apps/desktop/internal/keychain"
	"heya/apps/desktop/internal/heyaapi"
)

// Where Heya keeps what it pairs with (heyaapi.Credentials) and the cloud
// account's session (cloud.Blob).
//
// credentialsInFile has Heya keep them in files of the user's alone
// (internal/credfile, ~/.config/heya) instead of the login keychain. Heya for
// friends needs it while it is signed ad hoc: the keychain takes each update
// for another App and asks for the user's password to let it read them
// (decided). scripts/build-dist.sh sets it for an ad-hoc build
// (dist_build.go); the owner's builds keep them in the keychain.
var credentialsInFile bool

// keychainPrefix goes before the names of Heya's keychain items: "friend-"
// in Heya for friends signed with the Developer ID (dist_build.go), "" in
// the owner's builds. The keychain knows a Developer ID App by its team and
// identifier, which updates keep, so it never asks there; but an item an
// ad-hoc build left (0.1.0 and 0.2.0 kept "credentials" in the keychain)
// would ask once for the user's password before the new App could read or
// replace it. Items of their own names are never such an item.
var keychainPrefix string

// heyaDir is ~/.config/heya, or "" with no home of the user's own to put
// files in: then the keychain keeps them, asking after updates, rather than
// a directory others may share.
func heyaDir() string {
	if runtime.GOOS == "windows" {
		if local := os.Getenv("LOCALAPPDATA"); filepath.IsAbs(local) {
			return filepath.Join(local, "Heya", "desktop", "credentials")
		}
	}

	home, err := os.UserHomeDir()
	if err != nil || !filepath.IsAbs(home) {
		return ""
	}
	return filepath.Join(home, ".config", flavor.ConfigDir())
}

func credentialStore() heyaapi.Store {
	kc := keychain.NewAccount(keychainPrefix + keychain.CredentialsAccount)
	dir := heyaDir()
	if dir == "" {
		return kc
	}
	file := credfile.New(dir)
	if runtime.GOOS == "windows" || credentialsInFile {
		return file
	}
	// A friend's file still there after moveCredentialFiles: the keychain
	// did not take it, so the file stays in use and the pairing with it.
	if keychainPrefix != "" && file.Exists() {
		return fileFirst{file, kc}
	}
	return kc
}

// cloudBlob is where the session is kept: beside the pairing credentials.
func cloudBlob() cloud.Blob {
	kc := keychain.NewItem(keychainPrefix + "cloud")
	dir := heyaDir()
	if dir == "" {
		return kc
	}
	file := credfile.NewBlob(dir, "cloud.json")
	if runtime.GOOS == "windows" || credentialsInFile {
		return file
	}
	if keychainPrefix != "" && file.Exists() {
		return blobFirst{file, kc}
	}
	return kc
}

// fileFirst is the file a move left, used as the store, with the keychain
// item it was being moved to: forgetting the pairing (unpairing, a failed
// pairing) forgets it in both, so that a copy a half-done move left in the
// keychain does not come back at the next launch, once the file is gone.
type fileFirst struct {
	heyaapi.Store
	keychain heyaapi.Store
}

func (f fileFirst) Delete() error { return errors.Join(f.Store.Delete(), f.keychain.Delete()) }

// blobFirst is fileFirst for the cloud session: signing out forgets both.
type blobFirst struct {
	cloud.Blob
	keychain cloud.Blob
}

func (b blobFirst) Delete() error { return errors.Join(b.Blob.Delete(), b.keychain.Delete()) }

// maxMoveFailures is how many launches try to move the files before Heya
// stops trying and keeps the files, quietly.
const maxMoveFailures = 5

// moveCredentialFiles moves what an ad-hoc Heya for friends kept in
// ~/.config/heya (credentials.json, cloud.json) into the keychain, once
// Heya for friends is signed with the Developer ID (docs/design/app.md
// 「Heya 朋友版」): the same device and the same key, so the friend stays
// paired, signed in and connected, and no password is asked for. It runs
// before credentialStore and cloudBlob are read, and only while the login
// keychain is unlocked, with the keychain's dialogs off (keychainQuietly):
// it never asks for anything before the App is up. A file the keychain did
// not take stays and stays in use; the next launch tries again, until
// maxMoveFailures launches failed (counted in keychain-move.json).
func moveCredentialFiles() error {
	if runtime.GOOS == "windows" || credentialsInFile || keychainPrefix == "" {
		return nil
	}
	dir := heyaDir()
	if dir == "" {
		return nil
	}
	return moveFilesTo(dir, keychain.NewAccount(keychainPrefix+keychain.CredentialsAccount), keychain.NewItem(keychainPrefix+"cloud"), keychainQuietly)
}

func moveFilesTo(dir string, kc heyaapi.Store, item cloud.Blob, quietly func(func() error) error) error {
	file, blob := credfile.New(dir), credfile.NewBlob(dir, "cloud.json")
	if !file.Exists() && !blob.Exists() {
		return nil // nothing to move: the keychain is not even asked
	}
	marker := filepath.Join(dir, "keychain-move.json")
	var tried struct {
		Failures int `json:"failures"`
	}
	if data, err := os.ReadFile(marker); err == nil {
		_ = json.Unmarshal(data, &tried)
	}
	if tried.Failures >= maxMoveFailures {
		return nil
	}
	err := quietly(func() error { return errors.Join(moveCredentials(file, kc), moveBlob(blob, item)) })
	if err == nil {
		_ = os.Remove(marker)
		return nil
	}
	tried.Failures++
	if data, merr := json.Marshal(tried); merr == nil {
		_ = os.WriteFile(marker, data, 0o600)
	}
	return fmt.Errorf("move %d of %d: %w", tried.Failures, maxMoveFailures, err)
}

// moveCredentials copies the credentials of from to to, reads them back,
// and only then deletes them from from. Nothing to move is no error; from
// unreadable stays as it is (the App says so as before). When the copy
// cannot be read back as it was saved, it is deleted again, as far as the
// keychain lets.
func moveCredentials(from, to heyaapi.Store) error {
	c, err := from.Load()
	if errors.Is(err, heyaapi.ErrNoCredentials) {
		return nil
	}
	if err != nil {
		return err
	}
	undo := func(err error) error { return errors.Join(err, to.Delete()) }
	if err := to.Save(c); err != nil {
		return undo(err)
	}
	back, err := to.Load()
	if err != nil {
		return undo(err)
	}
	a, _ := json.Marshal(c)
	b, _ := json.Marshal(back)
	if !bytes.Equal(a, b) {
		return undo(errors.New("the keychain holds other credentials than were saved"))
	}
	return from.Delete()
}

// moveBlob is moveCredentials for the cloud session.
func moveBlob(from, to cloud.Blob) error {
	data, err := from.Load()
	if err != nil || data == nil {
		return err
	}
	undo := func(err error) error { return errors.Join(err, to.Delete()) }
	if err := to.Save(data); err != nil {
		return undo(err)
	}
	back, err := to.Load()
	if err != nil {
		return undo(err)
	}
	if !bytes.Equal(back, data) {
		return undo(errors.New("the keychain holds another session than was saved"))
	}
	return from.Delete()
}
