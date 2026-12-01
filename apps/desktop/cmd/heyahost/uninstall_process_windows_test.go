package main

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"
)

func TestWindowsUninstallStopsOldDesktop(t *testing.T) {
	root := t.TempDir()
	// A desktop left in a retired tree is handled by the process cleanup.
	old := startUninstallChild(t, filepath.Join(root, "versions.uninstalling", "v0.3.39-test", "Heya.exe"))
	outside := startUninstallChild(t, filepath.Join(root, "other", "Heya.exe"))
	current := filepath.Join(root, "versions", "v0.3.40-test")
	if err := os.MkdirAll(current, 0700); err != nil {
		t.Fatal(err)
	}
	writeTestFile(t, filepath.Join(root, "active.json"), []byte(`{"active":"v0.3.40-test"}`))
	serviceCalls := 0
	err := removeInstallationWithService(root, false, func(path, verb, sid string, stopHC bool) error {
		serviceCalls++
		if path != root || verb != "uninstall" || sid != "" || !stopHC {
			t.Fatalf("unexpected service call: %q %q %q", path, verb, sid)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if serviceCalls != 1 || old.running() || !outside.running() {
		t.Fatalf("service calls = %d, old running = %t, outside running = %t", serviceCalls, old.running(), outside.running())
	}
	for _, name := range []string{"versions", "versions.uninstalling", "active.json"} {
		if _, err := os.Stat(filepath.Join(root, name)); !errors.Is(err, os.ErrNotExist) {
			t.Fatalf("%s still exists or returned an unexpected error: %v", name, err)
		}
	}
}

func TestWindowsUninstallLogsStoppedProcess(t *testing.T) {
	root := t.TempDir()
	child := startUninstallChild(t, filepath.Join(root, "tools", "node.exe"))
	image, err := processImageFromHandle(child.handle)
	if err != nil {
		t.Fatal(err)
	}
	log, err := os.Create(filepath.Join(root, "uninstall.log"))
	if err != nil {
		t.Fatal(err)
	}
	defer log.Close()

	stderr := os.Stderr
	os.Stderr = log
	defer func() { os.Stderr = stderr }()
	if err := stopUninstallProcesses(root); err != nil {
		t.Fatal(err)
	}
	if child.running() {
		t.Fatal("uninstall child is still running")
	}

	output, err := os.ReadFile(log.Name())
	if err != nil {
		t.Fatal(err)
	}
	want := fmt.Sprintf("stop PID %d image %q\nterminated PID %d image %q\n",
		child.pid, image, child.pid, image)
	if string(output) != want {
		t.Fatalf("uninstall process log = %q, want %q", output, want)
	}
}

func TestWindowsUninstallNamesProcessItCannotTerminate(t *testing.T) {
	root := t.TempDir()
	child := startUninstallChild(t, filepath.Join(root, "versions", "v0.3.39-test", "Heya.exe"))
	// Model a process we can verify and wait on but lack termination rights for.
	err := closeUninstallProcesses([]uninstallProcess{child}, 0, 0)
	var blocked *uninstallBlocked
	want := fmt.Sprintf("Heya.exe (PID %d)", child.pid)
	if !errors.As(err, &blocked) || len(blocked.holders) != 1 || blocked.holders[0] != want ||
		!strings.Contains(err.Error(), "retry uninstall") || !child.running() {
		t.Fatalf("expected retry instructions for a live %s, got %v", want, err)
	}
}

func TestWindowsUninstallImageScope(t *testing.T) {
	root := `C:\Users\Alice\Heya`
	for path, want := range map[string]bool{
		`VERSIONS\v0.3.39-old\Heya.exe`:              true,
		`versions\v0.3.39-old\engine\node.exe`:       true,
		`versions.uninstalling\v0.3.39-old\Heya.exe`: true,
		`tools\hc\herdr-core.exe`:                    true,
		`HeyaHost.exe`:                               true,
		`.heya-host-123.old`:                         true,
		`versions\Heya.exe`:                          false,
		`versions-old\v0.3.39-old\Heya.exe`:          false,
		`..\HeyaOther\versions\v0.3.39-old\Heya.exe`: false,
		`desktop\Heya.exe`:                           false,
	} {
		if got := uninstallImage(root, filepath.Join(root, path)); got != want {
			t.Errorf("%s: got %t, want %t", path, got, want)
		}
	}
}

func TestWindowsUninstallChild(t *testing.T) {
	if os.Getenv("HEYA_TEST_UNINSTALL_CHILD") == "1" {
		time.Sleep(time.Minute)
	}
}

func startUninstallChild(t *testing.T, image string) uninstallProcess {
	t.Helper()
	executable, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(executable)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Dir(image), 0700); err != nil {
		t.Fatal(err)
	}
	writeTestFile(t, image, data)
	cmd := exec.Command(image, "-test.run=^TestWindowsUninstallChild$")
	cmd.Env = append(os.Environ(), "HEYA_TEST_UNINSTALL_CHILD=1")
	cmd.SysProcAttr = &syscall.SysProcAttr{CreationFlags: createNoWindow}
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_ = cmd.Process.Kill()
		_ = cmd.Wait()
	})
	pid := uint32(cmd.Process.Pid)
	handle, err := syscall.OpenProcess(uninstallQuery, false, pid)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = syscall.CloseHandle(handle) })
	return uninstallProcess{handle: handle, image: image, pid: pid}
}
