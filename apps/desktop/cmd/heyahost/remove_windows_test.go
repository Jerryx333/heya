package main

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"syscall"
	"testing"
)

func TestUninstallDoesNotFollowJunctions(t *testing.T) {
	outside := t.TempDir()
	marker := filepath.Join(outside, "keep.txt")
	writeTestFile(t, marker, []byte("keep"))
	local := t.TempDir()
	path := filepath.Join(local, "Heya")
	cmd := filepath.Join(os.Getenv("SystemRoot"), "System32", "cmd.exe")
	junction := func(name string) {
		t.Helper()
		output, err := exec.Command(cmd, "/d", "/c", "mklink", "/J", name, outside).CombinedOutput()
		if err != nil {
			t.Fatalf("mklink /J: %v: %s", err, output)
		}
	}
	junction(path)
	if err := removeInstallation(path, true); err == nil {
		t.Fatal("uninstall accepted a junction as its root")
	}
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(path, "cache"), 0700); err != nil {
		t.Fatal(err)
	}
	junction(filepath.Join(path, "tools"))
	junction(filepath.Join(path, "cache", "nested"))
	root, err := os.OpenRoot(path)
	if err != nil {
		t.Fatal(err)
	}
	defer root.Close()
	for _, name := range []string{"cache", "tools"} {
		if err := removeInstallItem(root, name); err != nil {
			t.Fatal(err)
		}
		if _, err := root.Lstat(name); !errors.Is(err, os.ErrNotExist) {
			t.Fatalf("%s was not removed: %v", name, err)
		}
	}
	if got := string(readTestFile(t, marker)); got != "keep" {
		t.Fatalf("junction target changed: %q", got)
	}
}

func TestWindowsUninstallPreservesDataWhenHeyaRenameIsBlocked(t *testing.T) {
	path := t.TempDir()
	files := []string{
		"heya/state", "desktop/credentials", "cache/file", "install.log",
		"versions/current/file", "versions.uninstalling/previous/file", "active.json",
	}
	for _, name := range files {
		file := filepath.Join(path, name)
		if err := os.MkdirAll(filepath.Dir(file), 0700); err != nil {
			t.Fatal(err)
		}
		writeTestFile(t, file, []byte(name))
	}

	// Simulate a process holding a state file open without FILE_SHARE_DELETE.
	holdUninstallFile(t, filepath.Join(path, "heya", "state"))
	child := startUninstallChild(t, filepath.Join(t.TempDir(), "herdr-core.exe"))

	var calls []string
	err := removeInstallationWithService(path, true, func(_, verb, _ string, stopHC bool) error {
		if stopHC != (verb == "uninstall") {
			t.Errorf("service %s stopHC=%t", verb, stopHC)
		}
		calls = append(calls, verb)
		return nil
	})
	if !errors.Is(err, syscall.Errno(32)) && !errors.Is(err, syscall.ERROR_ACCESS_DENIED) {
		t.Fatalf("expected HEYA_HOME rename to fail, got %v", err)
	}
	var blocked *uninstallBlocked
	want := fmt.Sprintf("herdr-core.exe (PID %d)", child.pid)
	if !errors.As(err, &blocked) || !slices.Contains(blocked.holders, want) || !child.running() {
		t.Fatalf("expected live outside process %s in blocked list, got %v", want, err)
	}
	if !slices.Equal(calls, []string{"uninstall", "install"}) {
		t.Fatalf("service calls = %v", calls)
	}
	for _, name := range files {
		if got := string(readTestFile(t, filepath.Join(path, name))); got != name {
			t.Errorf("%s changed to %q", name, got)
		}
	}
}

func TestWindowsUninstallResumesRetiredHeyaCleanup(t *testing.T) {
	path := t.TempDir()
	for _, name := range []string{"heya", retiredHeya, "pal", retiredPal, "desktop", "cache"} {
		if err := os.Mkdir(filepath.Join(path, name), 0700); err != nil {
			t.Fatal(err)
		}
		writeTestFile(t, filepath.Join(path, name, "file"), []byte(name))
	}
	service := func(_, _, _ string, _ bool) error { return nil }
	if err := removeInstallationWithService(path, false, service); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"heya", retiredHeya, "pal", retiredPal} {
		if got := string(readTestFile(t, filepath.Join(path, name, "file"))); got != name {
			t.Fatalf("keep-data changed %s to %q", name, got)
		}
	}
	if err := removeInstallationWithService(path, true, service); err != nil {
		t.Fatal(err)
	}
	entries, err := os.ReadDir(path)
	if err != nil || len(entries) != 0 {
		t.Fatalf("install root after retry: %v, %v", entries, err)
	}
}

func TestWindowsUninstallResumesWithOnlyRetiredHeya(t *testing.T) {
	path := t.TempDir()
	if err := os.Mkdir(filepath.Join(path, retiredHeya), 0700); err != nil {
		t.Fatal(err)
	}
	writeTestFile(t, filepath.Join(path, retiredHeya, "file"), []byte("retired"))
	if err := removeInstallationWithService(path, true, func(_, _, _ string, _ bool) error { return nil }); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Lstat(filepath.Join(path, retiredHeya)); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("retired directory still present or inaccessible: %v", err)
	}
}

func TestWindowsUninstallRollbackAttemptsEveryStep(t *testing.T) {
	cause := errors.New("uninstall failed")
	versionsErr := errors.New("versions rename failed")
	startupErr := errors.New("startup restore failed")
	var calls []string
	err := restoreUninstall(cause, true, map[string]bool{"heya": true, "pal": true}, func(from, to string) error {
		calls = append(calls, from+" -> "+to)
		if from == "versions.uninstalling" {
			return versionsErr
		}
		return nil
	}, func() error {
		calls = append(calls, "startup")
		return startupErr
	})
	if !slices.Equal(calls, []string{"versions.uninstalling -> versions", "heya.uninstalling -> heya", "pal.uninstalling -> pal", "startup"}) {
		t.Fatalf("rollback calls: %v", calls)
	}
	for _, want := range []error{cause, versionsErr, startupErr} {
		if !errors.Is(err, want) {
			t.Errorf("rollback error %v is missing %v", err, want)
		}
	}
}

func TestWindowsUninstallKeepsOtherDataUntilVersionTreeIsGone(t *testing.T) {
	path := t.TempDir()
	files := []string{"desktop/credentials", "tools/tool", "heya/state", "pal/state", "versions/current/file", "active.json"}
	for _, name := range files {
		file := filepath.Join(path, name)
		if err := os.MkdirAll(filepath.Dir(file), 0700); err != nil {
			t.Fatal(err)
		}
		writeTestFile(t, file, []byte(name))
	}
	// Force version cleanup to fail. Windows may reject either the rename
	// or the subsequent removal while an open file denies delete sharing.
	holdUninstallFile(t, filepath.Join(path, "versions", "current", "file"))
	var calls []string
	err := removeInstallationWithService(path, true, func(_, verb, _ string, _ bool) error {
		calls = append(calls, verb)
		return nil
	})
	if err == nil || !slices.Equal(calls, []string{"uninstall", "install"}) {
		t.Fatalf("expected version cleanup failure and rollback, got %v, service calls %v", err, calls)
	}
	for _, name := range files {
		if got := string(readTestFile(t, filepath.Join(path, name))); got != name {
			t.Errorf("%s changed to %q", name, got)
		}
	}
}

func TestWindowsUninstallDoesNotRollBackAfterVersionRemoval(t *testing.T) {
	path := t.TempDir()
	for _, name := range []string{"heya/state", "pal/state", "tools/tool", "versions/current/file", "active.json"} {
		file := filepath.Join(path, name)
		if err := os.MkdirAll(filepath.Dir(file), 0700); err != nil {
			t.Fatal(err)
		}
		writeTestFile(t, file, []byte(name))
	}
	holdUninstallFile(t, filepath.Join(path, "tools", "tool"))
	var calls []string
	err := removeInstallationWithService(path, true, func(_, verb, _ string, _ bool) error {
		calls = append(calls, verb)
		return nil
	})
	if err == nil || !slices.Equal(calls, []string{"uninstall"}) {
		t.Fatalf("expected cleanup failure after version removal, got %v, service calls %v", err, calls)
	}
	for _, name := range []string{"versions", "versions.uninstalling"} {
		if _, err := os.Lstat(filepath.Join(path, name)); !errors.Is(err, os.ErrNotExist) {
			t.Errorf("%s still present or inaccessible: %v", name, err)
		}
	}
	if got := string(readTestFile(t, filepath.Join(path, retiredHeya, "state"))); got != "heya/state" {
		t.Errorf("retired state changed to %q", got)
	}
	if got := string(readTestFile(t, filepath.Join(path, retiredPal, "state"))); got != "pal/state" {
		t.Errorf("retired legacy state changed to %q", got)
	}
}

func holdUninstallFile(t *testing.T, path string) {
	t.Helper()
	name, err := syscall.UTF16PtrFromString(path)
	if err != nil {
		t.Fatal(err)
	}
	handle, err := syscall.CreateFile(name, syscall.GENERIC_READ,
		syscall.FILE_SHARE_READ|syscall.FILE_SHARE_WRITE, nil, syscall.OPEN_EXISTING, 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { syscall.CloseHandle(handle) })
}

func TestServiceCommandArgs(t *testing.T) {
	for _, tc := range []struct {
		verb   string
		stopHC bool
		want   []string
	}{
		{"uninstall", true, []string{"service", "uninstall", "--stop-hc"}},
		{"uninstall", false, []string{"service", "uninstall"}},
		{"install", false, []string{"service", "install"}},
	} {
		if got := serviceCommandArgs(tc.verb, tc.stopHC); !slices.Equal(got, tc.want) {
			t.Errorf("serviceCommandArgs(%q, %t) = %q, want %q", tc.verb, tc.stopHC, got, tc.want)
		}
	}
}
