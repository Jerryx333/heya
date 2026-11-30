package main

import (
	"crypto/sha256"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestWriteAndVerifyWindowsRelease(t *testing.T) {
	dir := t.TempDir()
	paths := []string{"Heya.exe", "engine/node.exe", "engine/heya/bin/heya-bootstrap.mjs"}
	for _, path := range paths {
		full := filepath.Join(dir, path)
		if err := os.MkdirAll(filepath.Dir(full), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(full, []byte(path), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	commit := strings.Repeat("a", 40)
	got, err := writeRelease(dir, "1.2.3-beta.1", commit, localReleasePath)
	if err != nil {
		t.Fatal(err)
	}
	if got.id() != "v1.2.3-beta.1-"+commit || got.Platform != "win-x64" ||
		got.Channel != "friend" || got.Commit != commit || len(got.Files) != len(paths) {
		t.Fatalf("unexpected manifest: %+v", got)
	}
	for _, path := range paths {
		if got.Files[path] != fmt.Sprintf("%x", sha256.Sum256([]byte(path))) {
			t.Errorf("invalid SHA-256 for %s", path)
		}
	}
	if _, err := verifyRelease(dir, "v1.2.3-"+commit, localReleasePath); err == nil {
		t.Error("accepted a manifest under a different release ID")
	}
	extra := filepath.Join(dir, "extra.txt")
	if err := os.WriteFile(extra, []byte("extra"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := verifyRelease(dir, got.id(), localReleasePath); err == nil {
		t.Error("accepted a release with an unlisted file")
	}
	if err := os.Remove(extra); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, paths[1]), []byte("tampered"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := verifyRelease(dir, got.id(), localReleasePath); err == nil || !strings.Contains(err.Error(), "SHA-256") {
		t.Errorf("expected hash failure, got %v", err)
	}
}

func TestWindowsServiceElevationRoute(t *testing.T) {
	const sid = "S-1-5-21-100"
	for _, c := range []struct {
		name, verb, expected string
		split, elevated      bool
		want                 string
		reject               bool
	}{
		{name: "standard user", verb: "install"},
		{name: "administrator needs UAC", verb: "install", split: true, want: "install-service " + sid},
		{name: "already elevated", verb: "install", elevated: true},
		{name: "UAC raised same user's token", verb: "install", expected: sid, elevated: true},
		{name: "UAC supplied another account", verb: "install", expected: "S-1-5-21-200", elevated: true, reject: true},
		{name: "same SID without elevation", verb: "install", expected: sid, reject: true},
		{name: "uninstall elevation", verb: "uninstall", split: true, want: "uninstall-service " + sid},
	} {
		t.Run(c.name, func(t *testing.T) {
			args, err := serviceElevationArgs(c.verb, sid, c.expected, c.split, c.elevated)
			if (err != nil) != c.reject || strings.Join(args, " ") != c.want {
				t.Fatalf("route = %v, %v", args, err)
			}
		})
	}
}
