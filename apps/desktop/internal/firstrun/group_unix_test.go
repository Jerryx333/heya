//go:build !windows

package firstrun

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
)

func stoppedForGood(t *testing.T, name, pidFile, countFile string) {
	t.Helper()
	data, _ := os.ReadFile(pidFile)
	pid, err := strconv.Atoi(strings.TrimSpace(string(data)))
	if err != nil {
		t.Fatalf("%s: pid %q", name, data)
	}
	defer syscall.Kill(pid, syscall.SIGKILL)
	time.Sleep(50 * time.Millisecond)
	before, _ := os.ReadFile(countFile)
	time.Sleep(300 * time.Millisecond)
	if after, _ := os.ReadFile(countFile); string(after) != string(before) {
		t.Fatalf("%s: went on writing (%q, then %q)", name, before, after)
	}
	for deadline := time.Now().Add(time.Second); syscall.Kill(pid, 0) == nil; time.Sleep(20 * time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatalf("%s: %d left running", name, pid)
		}
	}
}

// What a stopped command started stops before run returns, even what pays no
// heed to being told (codex-sol: an installer going on would write while
// the guide goes ahead or tries again): a shell that waits ignoring SIGTERM
// too, or one that goes and leaves the child behind.
func TestStoppedCommandLeavesNothingRunning(t *testing.T) {
	m := newMac(t, "Applications")
	pidFile, countFile := filepath.Join(m.root, "left.pid"), filepath.Join(m.root, "left.count")
	for name, script := range map[string]string{
		"shell stays": `trap "" TERM; ` + left + `; echo started; wait`,
		"shell goes":  left + `; echo started; wait`,
	} {
		ctx, cancel := context.WithCancel(context.Background())
		started, stopped := make(chan struct{}, 1), make(chan error, 1)
		go func() {
			stopped <- m.guide.run(ctx, m.guide.command("/bin/sh", "-c", script, "sh", pidFile, countFile), func(text string) {
				if text == "started" {
					started <- struct{}{}
				}
			})
		}()
		select {
		case <-started:
		case <-time.After(10 * time.Second):
			t.Fatalf("%s: never started", name)
		}
		time.Sleep(100 * time.Millisecond) // the child counts
		cancel()
		select {
		case err := <-stopped:
			if err != context.Canceled {
				t.Errorf("%s: %v", name, err)
			}
		case <-time.After(stopWait + 5*time.Second):
			t.Fatalf("%s: never stopped", name)
		}
		stoppedForGood(t, name, pidFile, countFile)
	}
}

// Stopped as it ends of itself, both ready when run looks (codex-sol),
// what it left is stopped still; stopped before it starts, it never does.
func TestStoppedAsOrBeforeItStarts(t *testing.T) {
	m := newMac(t, "Applications")
	pidFile, countFile := filepath.Join(m.root, "left.pid"), filepath.Join(m.root, "left.count")
	defer func() { afterStart = nil }()
	started := false
	afterStart = func(*exec.Cmd) { started = true }
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if err := m.guide.run(ctx, m.guide.command("/bin/sh", "-c", `: > "$1"`, "sh", pidFile), func(string) {}); err != context.Canceled || started {
		t.Fatalf("stopped before it started: %v, started %v", err, started)
	}
	// select takes either of two ready cases at random: ten goes.
	for i := 0; i < 10; i++ {
		ctx, cancel := context.WithCancel(context.Background())
		afterStart = func(cmd *exec.Cmd) {
			// The shell has gone (and been reaped), its output closed, and then it is stopped.
			for syscall.Kill(cmd.Process.Pid, 0) == nil {
				time.Sleep(5 * time.Millisecond)
			}
			time.Sleep(30 * time.Millisecond)
			cancel()
		}
		name := fmt.Sprintf("go %d", i)
		if err := m.guide.run(ctx, m.guide.command("/bin/sh", "-c", left, "sh", pidFile, countFile), func(string) {}); err != context.Canceled {
			t.Errorf("%s: %v", name, err)
		}
		stoppedForGood(t, name, pidFile, countFile)
	}
}
