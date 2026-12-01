package main

import (
	"context"
	"os"
	"os/exec"
	"testing"
	"time"
)

func TestWindowsDesktopInstanceLockAcrossProcesses(t *testing.T) {
	if dir := os.Getenv("HEYA_DESKTOP_LOCK_TEST"); dir != "" {
		release, err := lockWindowsDesktop(dir)
		if err != nil {
			t.Fatal(err)
		}
		if release != nil {
			release()
			t.Fatal("second process opened the desktop lock")
		}
		return
	}
	dir := t.TempDir()
	release, err := lockWindowsDesktop(dir)
	if err != nil || release == nil {
		t.Fatalf("first process could not lock: %v", err)
	}
	defer func() {
		if release != nil {
			release()
		}
	}()
	ctx, cancel := context.WithTimeout(t.Context(), 15*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, os.Args[0], "-test.run=^TestWindowsDesktopInstanceLockAcrossProcesses$", "-test.timeout=10s")
	cmd.WaitDelay = 2 * time.Second
	cmd.Env = append(os.Environ(), "HEYA_DESKTOP_LOCK_TEST="+dir)
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("second process: %v: %s", err, out)
	}
	release()
	release = nil
	again, err := lockWindowsDesktop(dir)
	if err != nil || again == nil {
		t.Fatalf("relaunch could not lock: %v", err)
	}
	again()
}
