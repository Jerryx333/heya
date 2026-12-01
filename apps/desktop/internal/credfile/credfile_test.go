//go:build !windows

package credfile

import (
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"syscall"
	"testing"
	"time"

	"heya/apps/desktop/internal/heyaapi"
)

func sample() heyaapi.Credentials {
	return heyaapi.Credentials{
		URL:        "http://127.0.0.1:8790",
		DeviceID:   "dev-1",
		PrivateKey: []byte{0x30, 0x81, 0x87, 0x02, 0x01},
		Access:     &heyaapi.AccessToken{ID: "tok-1", Secret: "secret-token"},
		Relay:      &heyaapi.RelayInfo{URL: "https://example.com", Account: "acct", Host: "mac-1", Key: "relay-key", Token: "relay-token"},
		Route:      heyaapi.RouteRelay,
	}
}

func TestBeforePairingThereIsNothing(t *testing.T) {
	s := New(filepath.Join(t.TempDir(), "heya"))
	if _, err := s.Load(); !errors.Is(err, heyaapi.ErrNoCredentials) {
		t.Fatalf("load: %v", err)
	}
	if err := s.Delete(); err != nil {
		t.Fatalf("delete nothing: %v", err)
	}
}

func TestSavedCredentialsComeBackAndOnlyTheUserReadsThem(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "heya")
	s := New(dir)
	if err := s.Save(sample()); err != nil {
		t.Fatal(err)
	}
	got, err := s.Load()
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(got, sample()) {
		t.Fatalf("got %+v", got)
	}
	for path, want := range map[string]os.FileMode{dir: 0o700, filepath.Join(dir, "credentials.json"): 0o600} {
		info, err := os.Stat(path)
		if err != nil {
			t.Fatal(err)
		}
		if info.Mode().Perm() != want {
			t.Errorf("%s is %o, want %o", path, info.Mode().Perm(), want)
		}
	}
}

func TestSaveReplacesWholeAndLeavesNothingBeside(t *testing.T) {
	dir := t.TempDir()
	s := New(dir)
	if err := s.Save(sample()); err != nil {
		t.Fatal(err)
	}
	next := sample()
	next.DeviceID, next.Access, next.Relay, next.Route = "dev-2", nil, nil, ""
	if err := s.Save(next); err != nil {
		t.Fatal(err)
	}
	got, err := s.Load()
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(got, next) {
		t.Fatalf("got %+v", got)
	}
	entries, _ := os.ReadDir(dir)
	if len(entries) != 1 || entries[0].Name() != "credentials.json" {
		t.Fatalf("left %v", entries)
	}
}

func TestAFileOthersCouldReadIsMadePrivate(t *testing.T) {
	dir := t.TempDir()
	s := New(dir)
	if err := s.Save(sample()); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, "credentials.json")
	if err := os.Chmod(path, 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Load(); err != nil {
		t.Fatal(err)
	}
	if info, _ := os.Stat(path); info.Mode().Perm() != 0o600 {
		t.Fatalf("still %o", info.Mode().Perm())
	}
}

func TestDamagedCredentialsAreNotEchoed(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "credentials.json")
	for name, data := range map[string]string{
		"not json":   `{"deviceId":"secret-device","privateKey":`,
		"two values": `{"deviceId":"secret-device"} {"deviceId":"other"}`,
		"too large":  `{"deviceId":"` + strings.Repeat("x", maxSize) + `"}`,
	} {
		if err := os.WriteFile(path, []byte(data), 0o600); err != nil {
			t.Fatal(err)
		}
		_, err := New(dir).Load()
		if err == nil || errors.Is(err, heyaapi.ErrNoCredentials) || strings.Contains(err.Error(), "secret-device") {
			t.Errorf("%s: %v", name, err)
		}
	}
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(path, 0o700); err != nil {
		t.Fatal(err)
	}
	if _, err := New(dir).Load(); err == nil || errors.Is(err, heyaapi.ErrNoCredentials) {
		t.Fatalf("a directory: %v", err)
	}
}

func TestDeleteForgets(t *testing.T) {
	s := New(t.TempDir())
	if err := s.Save(sample()); err != nil {
		t.Fatal(err)
	}
	if err := s.Delete(); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Load(); !errors.Is(err, heyaapi.ErrNoCredentials) {
		t.Fatalf("after delete: %v", err)
	}
}

func TestAFIFOIsNotWaitedFor(t *testing.T) {
	dir := t.TempDir()
	if err := syscall.Mkfifo(filepath.Join(dir, "credentials.json"), 0o600); err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() { _, err := New(dir).Load(); done <- err }()
	select {
	case err := <-done:
		if err == nil || errors.Is(err, heyaapi.ErrNoCredentials) {
			t.Fatalf("load: %v", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("load waits for a writer")
	}
}

func TestASymbolicLinkIsNotFollowed(t *testing.T) {
	elsewhere := t.TempDir()
	if err := New(elsewhere).Save(sample()); err != nil {
		t.Fatal(err)
	}
	target := filepath.Join(elsewhere, "credentials.json")
	if err := os.Chmod(target, 0o644); err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	link := filepath.Join(dir, "credentials.json")
	if err := os.Symlink(target, link); err != nil {
		t.Fatal(err)
	}
	s := New(dir)
	if _, err := s.Load(); err == nil || errors.Is(err, heyaapi.ErrNoCredentials) {
		t.Fatalf("load through a link: %v", err)
	}
	if info, _ := os.Stat(target); info.Mode().Perm() != 0o644 {
		t.Fatalf("the link's target became %o", info.Mode().Perm())
	}
	// The next pairing saves a file in its place and leaves the target be.
	next := sample()
	next.DeviceID = "dev-2"
	if err := s.Save(next); err != nil {
		t.Fatal(err)
	}
	if info, err := os.Lstat(link); err != nil || !info.Mode().IsRegular() {
		t.Fatalf("after save: %v, %v", info, err)
	}
	if got, err := New(elsewhere).Load(); err != nil || got.DeviceID != "dev-1" {
		t.Fatalf("target: %+v, %v", got, err)
	}
}

func TestNoACLEvenInADirectoryThatHandsOneDown(t *testing.T) {
	if runtime.GOOS != "darwin" {
		t.Skip("macOS ACLs")
	}
	dir := t.TempDir()
	if out, err := exec.Command("/bin/chmod", "+a", "everyone allow read,file_inherit", dir).CombinedOutput(); err != nil {
		t.Fatalf("chmod +a: %v: %s", err, out)
	}
	// What the directory hands down, as seen on a file made in it.
	probe := filepath.Join(dir, "probe")
	if err := os.WriteFile(probe, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	if !hasACL(t, probe) {
		t.Fatal("the directory hands no ACL down: the test proves nothing")
	}
	if err := New(dir).Save(sample()); err != nil {
		t.Fatal(err)
	}
	if hasACL(t, filepath.Join(dir, "credentials.json")) {
		t.Fatal("the credentials carry an ACL")
	}
}

// hasACL reads ls -le, which lists a file's ACL entries after it.
func hasACL(t *testing.T, path string) bool {
	t.Helper()
	out, err := exec.Command("/bin/ls", "-led", path).Output()
	if err != nil {
		t.Fatal(err)
	}
	return len(strings.Split(strings.TrimSpace(string(out)), "\n")) > 1
}
