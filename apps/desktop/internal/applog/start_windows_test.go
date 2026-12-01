package applog

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestWindowsDesktopLogWhenCrashLogCannotOpen(t *testing.T) {
	local := t.TempDir()
	t.Setenv("LOCALAPPDATA", local)
	dir := filepath.Join(local, "Heya", "desktop", "logs")
	if Dir() != dir {
		t.Fatalf("logs at %s, want %s", Dir(), dir)
	}
	if err := os.MkdirAll(filepath.Join(dir, "crash.log"), 0700); err != nil {
		t.Fatal(err)
	}
	logs, err := Open(Dir(), "test", "", nil)
	if err != nil {
		t.Fatal(err)
	}
	defer logs.file.file.Close()
	logs.Log.Info("test setup step")
	data, err := os.ReadFile(filepath.Join(dir, "heya.log"))
	if err != nil {
		t.Fatal(err)
	}
	for _, text := range []string{"msg=start", "start crash log", "test setup step"} {
		if !strings.Contains(string(data), text) {
			t.Errorf("desktop log missing %q", text)
		}
	}
}
