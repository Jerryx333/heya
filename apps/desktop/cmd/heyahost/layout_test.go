package main

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const activeJSON = `{"active":"1.2.3-beta.1","previous":"1.2.2","pending":null,"generation":1}`

func TestActivationSchema(t *testing.T) {
	got, err := parseActivation([]byte(activeJSON))
	if err != nil || got.Active != "1.2.3-beta.1" || *got.Generation != 1 {
		t.Fatalf("parseActivation = %+v, %v", got, err)
	}
	for _, data := range []string{
		`{}`, `null`, activeJSON + `{}`,
		strings.Replace(activeJSON, `"generation":1`, `"generation":1,"generation":2`, 1),
		strings.Replace(activeJSON, `"pending":null,`, "", 1),
		strings.Replace(activeJSON, `"previous":"1.2.2"`, `"previous":[]`, 1),
		strings.Replace(activeJSON, `"generation":1`, `"generation":-1`, 1),
		strings.Replace(activeJSON, `"generation":1`, `"generation":9007199254740992`, 1),
	} {
		if _, err := parseActivation([]byte(data)); err == nil {
			t.Errorf("accepted malformed record %s", data)
		}
	}
}

func TestActivationRejectsWindowsPathEscapes(t *testing.T) {
	for _, id := range []string{"..", "../outside", `..\outside`, `C:\outside`, `\outside`, "disk:stream", "name.", "name ", "CON", "nul.txt"} {
		if validVersion(id) {
			t.Errorf("accepted version ID %q", id)
		}
	}
	if _, err := parseActivation([]byte(strings.Replace(activeJSON, "1.2.2", "../outside", 1))); err == nil {
		t.Error("accepted traversal in previous")
	}
}

func TestLocateKeepsActiveDuringPendingTrial(t *testing.T) {
	root := t.TempDir()
	active := filepath.Join(root, "versions", "active")
	bin := filepath.Join(active, "engine", "heya", "bin")
	if err := os.MkdirAll(bin, 0700); err != nil {
		t.Fatal(err)
	}
	for name, data := range map[string]string{
		filepath.Join(root, "active.json"):          `{"active":"active","previous":null,"pending":"missing","generation":13,"testing":true}`,
		filepath.Join(active, "release.json"):       "{}",
		filepath.Join(active, "engine", "node.exe"): "",
		filepath.Join(bin, "heya-bootstrap.mjs"):     "",
	} {
		if err := os.WriteFile(name, []byte(data), 0600); err != nil {
			t.Fatal(err)
		}
	}
	found, err := locate(root, localReleasePath)
	if err != nil || found.Directory != active {
		t.Fatalf("stable entry points resolved %q, %v", found.Directory, err)
	}
}

func TestLocateRejectsRedirectedVersionAndMissingRelease(t *testing.T) {
	root := t.TempDir()
	version := filepath.Join(root, "versions", "1.2.3-beta.1")
	bin := filepath.Join(version, "engine", "heya", "bin")
	if err := os.MkdirAll(bin, 0o700); err != nil {
		t.Fatal(err)
	}
	files := map[string]string{
		filepath.Join(root, "active.json"):           activeJSON,
		filepath.Join(version, "engine", "node.exe"): "",
		filepath.Join(bin, "heya-bootstrap.mjs"):      "",
	}
	for name, content := range files {
		if err := os.WriteFile(name, []byte(content), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	check := func(path string, dir bool) error {
		info, err := os.Lstat(path)
		if err != nil {
			return err
		}
		if info.Mode()&os.ModeSymlink != 0 || dir != info.IsDir() {
			return fmt.Errorf("unexpected path type: %s", path)
		}
		return nil
	}
	if _, err := locate(root, check); err == nil || !strings.Contains(err.Error(), "release.json") {
		t.Fatalf("expected missing release.json, got %v", err)
	}
	if err := os.WriteFile(filepath.Join(version, "release.json"), []byte("{}"), 0o600); err != nil {
		t.Fatal(err)
	}
	found, err := locate(root, check)
	if err != nil || found.Bootstrap != filepath.Join(bin, "heya-bootstrap.mjs") {
		t.Fatalf("locate = %+v, %v", found, err)
	}
	if _, err := locate(root, func(path string, dir bool) error {
		if path == version {
			return fmt.Errorf("reparse point")
		}
		return check(path, dir)
	}); err == nil || err.Error() != "reparse point" {
		t.Fatalf("expected reparse rejection, got %v", err)
	}
}
