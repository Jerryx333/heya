package main

import (
	"encoding/json"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestMain(m *testing.M) {
	// Copies of this binary stand in for Node. No installed Node or user state
	// is required to perform the real Windows process scan and activation.
	if os.Getenv("HEYA_TEST_TRIAL_NODE") == "1" && strings.EqualFold(filepath.Base(os.Args[0]), "node.exe") {
		if len(os.Args) >= 2 && filepath.Base(os.Args[1]) == "statusline-cli.ts" {
			_, _ = io.Copy(io.Discard, os.Stdin)
			os.Exit(0)
		}
		if trial := os.Getenv("HEYA_HEYA_TRIAL"); trial != "" {
			status := fmt.Sprintf(`{"supervisor":{"pid":%d},"daemonReady":true,"hcReady":true,"trialReady":%q}`, os.Getpid(), trial)
			runtime := filepath.Join("heya", "runtime")
			if os.MkdirAll(runtime, 0700) == nil && os.WriteFile(filepath.Join(runtime, "windows-supervisor.json"), []byte(status), 0600) == nil {
				_, _ = io.Copy(io.Discard, os.Stdin)
				os.Exit(0)
			}
		}
		os.Exit(1)
	}
	os.Exit(m.Run())
}

func TestWindowsTrialActivatesWithLegacyStatuslineHoldingStdin(t *testing.T) {
	local := t.TempDir()
	t.Setenv("LOCALAPPDATA", local)
	t.Setenv("HEYA_TEST_TRIAL_NODE", "1")
	root := filepath.Join(local, "Heya")
	if err := run([]string{"setup-root"}); err != nil {
		t.Fatal(err)
	}
	installFixture := func(digit string, active bool) string {
		t.Helper()
		stage, _ := testRelease(t, root, digit)
		writeTestFile(t, filepath.Join(stage, "engine", "node.exe"), readTestFile(t, os.Args[0]))
		if err := os.Remove(filepath.Join(stage, releaseManifest)); err != nil {
			t.Fatal(err)
		}
		release, err := writeRelease(stage, "1.2.3", strings.Repeat(digit, 40), checkPath)
		if err != nil {
			t.Fatal(err)
		}
		id := release.id()
		if active {
			err = activateRelease(root, stage, id)
		} else {
			err = os.Rename(stage, filepath.Join(root, "versions", id))
		}
		if err != nil {
			t.Fatal(err)
		}
		return id
	}
	if err := os.MkdirAll(filepath.Join(root, "heya"), 0700); err != nil {
		t.Fatal(err)
	}
	old := installFixture("a", true)
	next := installFixture("b", false)
	stable, err := locate(root, checkPath)
	if err != nil {
		t.Fatal(err)
	}
	stable.Pending, _ = json.Marshal(next)
	if err := storeActivation(root, stable.Activation); err != nil {
		t.Fatal(err)
	}
	script := filepath.Join(stable.Directory, "engine", "heya", "src", "agent", "statusline-cli.ts")
	holdOpen := func(args ...string) (io.WriteCloser, <-chan error) {
		t.Helper()
		cmd := exec.CommandContext(t.Context(), stable.Node, args...)
		stdin, err := cmd.StdinPipe()
		if err != nil {
			t.Fatal(err)
		}
		if err := cmd.Start(); err != nil {
			t.Fatal(err)
		}
		done := make(chan error, 1)
		go func() { done <- cmd.Wait(); close(done) }()
		t.Cleanup(func() { _ = stdin.Close(); <-done })
		return stdin, done
	}

	// An extra argument makes this a different invocation and must preserve
	// the writer barrier, even though the executable and script match.
	otherIn, otherDone := holdOpen(script, "extra")
	if running, err := versionProcesses(filepath.Join(root, "versions"), root); err != nil || !running {
		t.Fatalf("expected unrecognized Node to block the snapshot: %v, %v", running, err)
	}
	select {
	case <-otherDone:
		t.Fatal("unrecognized Node was terminated")
	case <-time.After(300 * time.Millisecond):
	}
	_ = otherIn.Close()
	if err := <-otherDone; err != nil {
		t.Fatal(err)
	}

	// Use the forward-slash argv emitted by windowsCommandLine.
	_, legacyDone := holdOpen(filepath.ToSlash(script))
	done, stop, err := tryPending(root, stable, next)
	if err != nil || done == nil {
		log, _ := os.ReadFile(filepath.Join(root, "update.log"))
		t.Fatalf("trial did not start: %v\n%s", err, log)
	}
	defer func() {
		stop()
		if err := <-done; err != nil {
			t.Error(err)
		}
	}()
	select {
	case err := <-legacyDone:
		if err != nil {
			t.Fatalf("failed to terminate legacy statusline: %v", err)
		}
	case <-time.After(time.Second):
		t.Fatal("legacy statusline still running")
	}
	log := readTestFile(t, filepath.Join(root, "update.log"))
	if !strings.Contains(string(log), "ended legacy statusline for trial snapshot: version="+old+" PID=") {
		t.Fatalf("legacy statusline termination was not logged: %s", log)
	}
	found, err := locate(root, checkPath)
	if err != nil || found.Active != next || pendingID(found.Activation) != "" || string(found.Previous) != fmt.Sprintf("%q", old) {
		t.Fatalf("trial did not activate candidate: %+v, %v", found, err)
	}
}
