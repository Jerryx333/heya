package heyacli

import (
	"os"
	"path/filepath"
	"testing"
)

func TestWindowsLocateInstalledEngine(t *testing.T) {
	local := t.TempDir()
	root := filepath.Join(local, "Heya")
	version := filepath.Join(root, "versions", "test-1")
	w := Where{Getenv: func(key string) string {
		if key == "LOCALAPPDATA" {
			return local
		}
		return ""
	}}
	write := func(path, content string) {
		t.Helper()
		if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(content), 0600); err != nil {
			t.Fatal(err)
		}
	}
	active := filepath.Join(root, "active.json")
	bootstrap := filepath.Join(version, "engine", "heya", "bin", "heya-bootstrap.mjs")
	write(active, `{"active":"test-1","previous":null,"pending":null,"generation":0}`)
	write(filepath.Join(version, "release.json"), "{}")
	write(filepath.Join(version, "engine", "node.exe"), "")
	write(bootstrap, "")
	engine, err := w.locate()
	if err != nil || engine.CLI() != bootstrap || engine.HeyaHome != filepath.Join(root, "heya") {
		t.Fatalf("locate = %+v, %v", engine, err)
	}
	if err := os.Remove(bootstrap); err != nil {
		t.Fatal(err)
	}
	if _, err := w.locate(); err == nil {
		t.Fatal("missing bootstrap accepted")
	}
	write(active, `{"active":"missing-version","previous":null,"pending":null,"generation":0}`)
	if _, err := w.locate(); err == nil {
		t.Fatal("missing version accepted")
	}
	write(active, `{"active":"../outside","generation":0}`)
	if _, err := w.locate(); err == nil {
		t.Fatal("corrupt activation accepted")
	}
}
