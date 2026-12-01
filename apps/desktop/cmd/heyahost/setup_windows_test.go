package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"
	"unsafe"
)

func installerTestStage(t *testing.T, versions string) string {
	t.Helper()
	dir, err := syscall.UTF16PtrFromString(versions)
	if err != nil {
		t.Fatal(err)
	}
	prefix, _ := syscall.UTF16PtrFromString("ns")
	var name [syscall.MAX_PATH]uint16
	result, _, err := syscall.NewLazyDLL("kernel32.dll").NewProc("GetTempFileNameW").Call(
		uintptr(unsafe.Pointer(dir)), uintptr(unsafe.Pointer(prefix)), 0, uintptr(unsafe.Pointer(&name[0])))
	if result == 0 {
		t.Fatalf("GetTempFileNameW(%q): %v", versions, err)
	}
	stage := syscall.UTF16ToString(name[:])
	if err := os.Remove(stage); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(stage, 0o700); err != nil {
		t.Fatal(err)
	}
	return stage
}

func TestActivateFirstWindowsInstall(t *testing.T) {
	for _, scenario := range []string{"empty local app data", "preserved heya data"} {
		t.Run(scenario, func(t *testing.T) {
			local := t.TempDir()
			t.Setenv("LOCALAPPDATA", local)
			root := filepath.Join(local, "Heya")
			heyaData := filepath.Join(root, "heya", "keep.txt")
			if scenario == "preserved heya data" {
				if err := os.MkdirAll(filepath.Dir(heyaData), 0o700); err != nil {
					t.Fatal(err)
				}
				if err := os.WriteFile(heyaData, []byte("keep"), 0o600); err != nil {
					t.Fatal(err)
				}
			}
			if err := run([]string{"setup-root"}); err != nil {
				t.Fatal(err)
			}
			active := filepath.Join(root, "active.json")
			if _, err := os.Stat(active); !os.IsNotExist(err) {
				t.Fatalf("expected no active.json before activation, got %v", err)
			}
			stage, id := testRelease(t, root, "a")
			if err := run([]string{"setup-activate", stage, id}); err != nil {
				t.Fatal(err)
			}
			if _, err := os.Stat(stage); !os.IsNotExist(err) {
				t.Fatalf("expected the staging directory to be moved, got %v", err)
			}
			record, err := os.ReadFile(active)
			if err != nil {
				t.Fatal(err)
			}
			var fields map[string]json.RawMessage
			if err := json.Unmarshal(record, &fields); err != nil {
				t.Fatal(err)
			}
			if string(fields["active"]) != `"`+id+`"` || string(fields["generation"]) != "1" ||
				string(fields["previous"]) != "null" || string(fields["pending"]) != "null" {
				t.Fatalf("unexpected first activation record: %s", record)
			}
			if scenario == "preserved heya data" {
				if data, err := os.ReadFile(heyaData); err != nil || string(data) != "keep" {
					t.Fatalf("preserved heya data: %q, %v", data, err)
				}
			}
		})
	}
}

func testRelease(t *testing.T, root, commitDigit string) (string, string) {
	t.Helper()
	stage := installerTestStage(t, filepath.Join(root, "versions"))
	for _, name := range []string{"Heya.exe", "engine/node.exe", "engine/heya/bin/heya-bootstrap.mjs"} {
		path := filepath.Join(stage, name)
		if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
			t.Fatal(err)
		}
		writeTestFile(t, path, []byte(name))
	}
	release, err := writeRelease(stage, "1.2.3", strings.Repeat(commitDigit, 40), checkPath)
	if err != nil {
		t.Fatal(err)
	}
	return stage, release.id()
}

func writeTestFile(t *testing.T, path string, data []byte) {
	t.Helper()
	if err := os.WriteFile(path, data, 0o600); err != nil {
		t.Fatal(err)
	}
}

func readTestFile(t *testing.T, path string) []byte {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return data
}

func TestWindowsHostOverlayChild(t *testing.T) {
	root := os.Getenv("HEYA_HOST_OVERLAY_TEST")
	if root == "" {
		return
	}
	writeTestFile(t, filepath.Join(root, "ready"), nil)
	deadline := time.Now().Add(30 * time.Second)
	for time.Now().Before(deadline) {
		if _, err := os.Stat(filepath.Join(root, "exit")); err == nil {
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatal("parent did not request exit")
}

func TestWindowsSetupReplacesRunningHost(t *testing.T) {
	root := t.TempDir()
	if err := ensureInstallRoot(root); err != nil {
		t.Fatal(err)
	}
	executable, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	image := readTestFile(t, executable)
	target := filepath.Join(root, hostImage)
	writeTestFile(t, target, image)
	cmd := exec.Command(target, "-test.run=^TestWindowsHostOverlayChild$")
	cmd.Env = append(os.Environ(), "HEYA_HOST_OVERLAY_TEST="+root)
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() { done <- cmd.Wait(); close(done) }()
	t.Cleanup(func() { _ = cmd.Process.Kill(); <-done })
	deadline := time.Now().Add(10 * time.Second)
	for {
		if _, err := os.Stat(filepath.Join(root, "ready")); err == nil {
			break
		}
		select {
		case err := <-done:
			t.Fatalf("child exited before ready: %v", err)
		default:
		}
		if time.Now().After(deadline) {
			t.Fatal("child did not map the installed Host")
		}
		time.Sleep(20 * time.Millisecond)
	}

	nextHost := filepath.Join(root, "incoming.exe")
	nextImage := append(image, []byte("incoming Host PE overlay")...)
	writeTestFile(t, nextHost, nextImage)
	stage, id := testRelease(t, root, "b")
	// Confirm this process reproduces the old installer's mapped-image error.
	if err := atomicInstallFile(target, bytes.NewReader(nextImage)); err == nil {
		t.Fatal("baseline replacement unexpectedly replaced the mapped executable")
	}
	if err := activateReleaseWithHost(root, stage, id, nextHost, moveInstallFile); err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(readTestFile(t, target), nextImage) {
		t.Fatal("new Host image was not installed")
	}
	backups, err := filepath.Glob(filepath.Join(root, hostSwapPrefix+"*.old"))
	if err != nil || len(backups) != 1 {
		t.Fatalf("expected one mapped backup, got %v (%v)", backups, err)
	}
	if !bytes.Equal(readTestFile(t, backups[0]), image) {
		t.Fatal("old mapped image was not retained")
	}
	if record, err := parseActivation(readTestFile(t, filepath.Join(root, "active.json"))); err != nil || record.Active != id {
		t.Fatalf("new release was not activated: %v", err)
	}
	// Only the original child can acknowledge the exit marker by exiting normally.
	writeTestFile(t, filepath.Join(root, "exit"), nil)
	if err := <-done; err != nil {
		t.Fatalf("old Host did not survive installation: %v", err)
	}
	cleanOldHostImages(root)
	if _, err := os.Stat(backups[0]); !os.IsNotExist(err) {
		t.Fatalf("inactive Host backup still exists: %v", err)
	}
}

func TestWindowsSetupSkipsSameHostHash(t *testing.T) {
	root := t.TempDir()
	executable, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	writeTestFile(t, filepath.Join(root, hostImage), readTestFile(t, executable))
	committed := false
	err = installHostImage(root, executable, func(_, _ string, _ bool) error {
		t.Fatal("matching Host was moved")
		return nil
	}, func() error {
		committed = true
		return nil
	})
	if err != nil || !committed {
		t.Fatalf("same image: committed=%v, error=%v", committed, err)
	}
}

func TestWindowsSetupRollsBackHostAndActivation(t *testing.T) {
	for _, failAt := range []string{"move new image", "write active.json"} {
		t.Run(failAt, func(t *testing.T) {
			root := t.TempDir()
			if err := ensureInstallRoot(root); err != nil {
				t.Fatal(err)
			}
			stage, oldID := testRelease(t, root, "a")
			if err := activateRelease(root, stage, oldID); err != nil {
				t.Fatal(err)
			}
			target := filepath.Join(root, hostImage)
			oldHost := readTestFile(t, target)
			active := filepath.Join(root, "active.json")
			oldActive := readTestFile(t, active)
			nextHost := filepath.Join(root, "incoming.exe")
			writeTestFile(t, nextHost, []byte("new image"))
			stage, id := testRelease(t, root, "b")
			denied := syscall.ERROR_ACCESS_DENIED
			expected := "install Host image"
			if failAt == "write active.json" {
				expected = "write activation record"
				name, err := syscall.UTF16PtrFromString(active)
				if err != nil {
					t.Fatal(err)
				}
				handle, err := syscall.CreateFile(name, syscall.GENERIC_READ,
					syscall.FILE_SHARE_READ|syscall.FILE_SHARE_WRITE, nil, syscall.OPEN_EXISTING, 0, 0)
				if err != nil {
					t.Fatal(err)
				}
				defer syscall.CloseHandle(handle) // Allow readers but reject replacement.
			}
			err := activateReleaseWithHost(root, stage, id, nextHost, func(from, to string, replace bool) error {
				if failAt == "move new image" && to == target && !strings.HasSuffix(from, ".old") {
					return denied
				}
				return moveInstallFile(from, to, replace)
			})
			if err == nil || !strings.Contains(err.Error(), expected) {
				t.Fatalf("expected %s failure, got %v", failAt, err)
			}
			if failAt == "move new image" && !errors.Is(err, denied) {
				t.Fatalf("lost original Win32 error: %v", err)
			}
			if !bytes.Equal(readTestFile(t, active), oldActive) || !bytes.Equal(readTestFile(t, target), oldHost) {
				t.Fatal("failed install changed the active record or installed Host")
			}
			if _, err := os.Stat(filepath.Join(root, "versions", id)); !os.IsNotExist(err) {
				t.Fatalf("failed release left at final path: %v", err)
			}
			if matches, _ := filepath.Glob(filepath.Join(root, hostSwapPrefix+"*")); len(matches) != 0 {
				t.Fatalf("left Host transaction files: %v", matches)
			}
		})
	}
}

func TestWindowsSetupQuarantinesInvalidReleaseUnlessActiveOrPrevious(t *testing.T) {
	for _, role := range []string{"unreferenced", "active", "previous", "pending"} {
		t.Run(role, func(t *testing.T) {
			root := t.TempDir()
			if err := ensureInstallRoot(root); err != nil {
				t.Fatal(err)
			}
			old, oldID := testRelease(t, root, "a")
			if err := activateRelease(root, old, oldID); err != nil {
				t.Fatal(err)
			}
			stage, id := testRelease(t, root, "b")
			dest := filepath.Join(root, "versions", id)
			dirty, _ := testRelease(t, root, "b")
			if err := os.Rename(dirty, dest); err != nil {
				t.Fatal(err)
			}
			cache := filepath.Join("engine", "heya", ".node-compile-cache", "entry")
			if err := os.MkdirAll(filepath.Dir(filepath.Join(dest, cache)), 0700); err != nil {
				t.Fatal(err)
			}
			writeTestFile(t, filepath.Join(dest, cache), []byte("old cache"))
			active := filepath.Join(root, "active.json")
			state, err := parseActivation(readTestFile(t, active))
			if err != nil {
				t.Fatal(err)
			}
			switch role {
			case "active":
				state.Active = strings.ToUpper(id)
			case "previous":
				state.Previous, _ = json.Marshal(id)
			case "pending":
				state.Pending, _ = json.Marshal(id)
				state.RetryCount, state.RetryAfter = 1, 1800000000
			}
			if err := storeActivation(root, state); err != nil {
				t.Fatal(err)
			}
			before := readTestFile(t, active)
			err = activateRelease(root, stage, id)
			if role == "active" || role == "previous" {
				if err == nil || !strings.Contains(err.Error(), role) {
					t.Fatalf("expected %s error, got %v", role, err)
				}
				readTestFile(t, filepath.Join(dest, cache))
				if !bytes.Equal(before, readTestFile(t, active)) {
					t.Fatal("activation changed after rejecting referenced release")
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			installed, err := parseActivation(readTestFile(t, active))
			if err != nil {
				t.Fatal(err)
			}
			var previous string
			if err := json.Unmarshal(installed.Previous, &previous); err != nil {
				t.Fatal(err)
			}
			if installed.Active != id || previous != oldID || *installed.Generation != *state.Generation+1 {
				t.Fatal("replacement did not activate with the old active release as rollback")
			}
			if pendingID(installed) != "" || installed.Testing || installed.TrialSnapshot ||
				installed.RetryCount != 0 || installed.RetryAfter != 0 {
				t.Fatal("replacement retained pending trial state")
			}
			if _, err := verifyRelease(dest, id, checkPath); err != nil {
				t.Fatal(err)
			}
			matches, err := filepath.Glob(filepath.Join(root, "versions", ".invalid-*", id, cache))
			if err != nil || len(matches) != 1 {
				t.Fatalf("missing quarantined cache: %v, %v", matches, err)
			}
		})
	}
}

func TestWindowsInstallerSupersedesPending(t *testing.T) {
	local := t.TempDir()
	t.Setenv("LOCALAPPDATA", local)
	root := filepath.Join(local, "Heya")
	if err := run([]string{"setup-root"}); err != nil {
		t.Fatal(err)
	}
	stage, active := testRelease(t, root, "a")
	if err := run([]string{"setup-activate", stage, active}); err != nil {
		t.Fatal(err)
	}
	found, err := locate(root, checkPath)
	if err != nil {
		t.Fatal(err)
	}
	stage, next := testRelease(t, root, "b")
	found.Pending = []byte(`"deferred"`)
	found.RetryCount, found.RetryAfter = 1, 1800000000
	if err := storeActivation(root, found.Activation); err != nil {
		t.Fatal(err)
	}
	if err := run([]string{"setup-activate", stage, next}); err != nil {
		t.Fatal(err)
	}
	found, err = locate(root, checkPath)
	if err != nil || found.Active != next || pendingID(found.Activation) != "" ||
		found.RetryCount != 0 || len(found.Failed) != 0 {
		t.Fatalf("overlay did not replace pending: %+v, %v", found, err)
	}
}

func TestWindowsTrialSnapshotRestoresAndRemovesNewSidecars(t *testing.T) {
	root := filepath.Join(t.TempDir(), "Heya")
	home := filepath.Join(root, "heya")
	if err := os.MkdirAll(home, 0700); err != nil {
		t.Fatal(err)
	}
	put := func(name, data string) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(home, name), []byte(data), 0600); err != nil {
			t.Fatal(err)
		}
	}
	put("heya.db", "stable db")
	put("heya.db-wal", "stable wal")
	put("config.json", "stable config")
	if err := saveTrial(root); err != nil {
		t.Fatal(err)
	}
	put("heya.db", "candidate db")
	put("config.json", "candidate config")
	put("state.db-wal", "new")
	if err := os.Remove(filepath.Join(home, "heya.db-wal")); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if err := restoreTrial(root); err != nil {
			t.Fatal(err)
		}
		for name, expected := range map[string]string{"heya.db": "stable db", "heya.db-wal": "stable wal", "config.json": "stable config"} {
			data, err := os.ReadFile(filepath.Join(home, name))
			if err != nil || string(data) != expected {
				t.Fatalf("restore %s: %q, %v", name, data, err)
			}
		}
		if _, err := os.Stat(filepath.Join(home, "state.db-wal")); !os.IsNotExist(err) {
			t.Fatalf("new sidecar still exists: %v", err)
		}
	}
}

func TestWindowsUpdateLockWaitsAndTimesOut(t *testing.T) {
	root := t.TempDir()
	unlock, err := lockUpdate(root)
	if err != nil {
		t.Fatal(err)
	}
	released := false
	defer func() {
		if !released {
			unlock()
		}
	}()
	if acquired, err := waitHostFile(root, "update.lock", 20*time.Millisecond); err == nil {
		acquired()
		t.Fatal("acquired an already held lock")
	}
	result := make(chan error, 1)
	go func() {
		acquired, err := waitHostFile(root, "update.lock", 3*time.Second)
		if err == nil {
			acquired()
		}
		result <- err
	}()
	unlock()
	released = true
	if err := <-result; err != nil {
		t.Fatal(err)
	}
}

func TestWindowsInstallerWaitsForPriorDesktopExit(t *testing.T) {
	if os.Getenv("HEYA_INSTALLER_DESKTOP_TEST") == "1" {
		// Stay alive like an older desktop that has no instance lock.
		_, _ = io.Copy(io.Discard, os.Stdin)
		return
	}
	local := t.TempDir()
	t.Setenv("LOCALAPPDATA", local)
	root := filepath.Join(local, "Heya")
	if err := run([]string{"setup-root"}); err != nil {
		t.Fatal(err)
	}
	stage, active := testRelease(t, root, "a")
	if err := run([]string{"setup-activate", stage, active}); err != nil {
		t.Fatal(err)
	}
	activePath := filepath.Join(root, "active.json")
	before := readTestFile(t, activePath)
	hostBefore := readTestFile(t, filepath.Join(root, hostImage))
	// A previous release can still be running after the background switched.
	oldDir := filepath.Join(root, "versions", "old-release")
	if err := os.Mkdir(oldDir, 0700); err != nil {
		t.Fatal(err)
	}
	oldExe := filepath.Join(oldDir, "Heya.exe")
	writeTestFile(t, oldExe, readTestFile(t, os.Args[0]))
	cmd := exec.CommandContext(t.Context(), oldExe, "-test.run=^TestWindowsInstallerWaitsForPriorDesktopExit$")
	cmd.Env = append(os.Environ(), "HEYA_INSTALLER_DESKTOP_TEST=1")
	stdin, err := cmd.StdinPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() {
		_ = stdin.Close()
		if cmd.ProcessState == nil {
			_ = cmd.Wait()
		}
	}()

	stage, next := testRelease(t, root, "b")
	args := []string{"setup-activate", stage, next}
	if pid, err := installedDesktopPID(root); err != nil || pid != uint32(cmd.Process.Pid) {
		t.Fatalf("desktop PID=%d want %d, err=%v", pid, cmd.Process.Pid, err)
	}
	if code := hostExitCode(args); code != 23 {
		t.Fatalf("installer exit code=%d, want close-desktop status", code)
	}
	if code := hostExitCode([]string{"setup-remove"}); code != 1 {
		t.Fatalf("setup-remove without data policy returned %d, want usage error", code)
	}
	if code := hostExitCode([]string{"setup-remove", "delete-data"}); code != 23 {
		t.Fatalf("uninstaller exit code=%d, want close-desktop status", code)
	}
	if !bytes.Equal(before, readTestFile(t, activePath)) || !bytes.Equal(hostBefore, readTestFile(t, filepath.Join(root, hostImage))) {
		t.Fatal("activation or Host changed before the desktop exited")
	}
	_ = stdin.Close()
	if err := cmd.Wait(); err != nil {
		t.Fatal(err)
	}
	if err := run(args); err != nil {
		t.Fatal(err)
	}
	found, err := locate(root, checkPath)
	if err != nil || found.Active != next {
		t.Fatalf("installer did not switch after the prior desktop exited: %+v, %v", found, err)
	}
}
