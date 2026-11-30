package firstrun

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"time"
)

func (g *Guide) exec(ctx context.Context, cmd *exec.Cmd) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if err := cmd.Start(); err != nil {
		return err
	}
	// Keep a handle open while taskkill uses the PID so Windows cannot
	// recycle that PID even if cmd.Wait has already reaped the root.
	var result error
	if err := cmd.Process.WithHandle(func(uintptr) {
		result = waitForCommand(ctx, cmd)
	}); err != nil {
		return errors.Join(err, cmd.Process.Kill(), cmd.Wait())
	}
	return result
}

func waitForCommand(ctx context.Context, cmd *exec.Cmd) error {
	done := make(chan error, 1)
	go func() { done <- cmd.Wait() }()
	if afterStart != nil {
		afterStart(cmd)
	}
	select {
	case err := <-done:
		if ctx.Err() != nil {
			return errors.Join(ctx.Err(), errors.New("firstrun: cannot stop descendants after the root process exits"))
		}
		if errors.Is(err, exec.ErrWaitDelay) {
			return nil
		}
		return err
	case <-ctx.Done():
	}

	// taskkill can clean a tree while its root is present. A Windows
	// installer would need a Job Object to retain descendants after root exit.
	stop, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	root := os.Getenv("SystemRoot")
	if !filepath.IsAbs(root) {
		return errors.Join(ctx.Err(), errors.New("firstrun: cannot locate Windows taskkill"))
	}
	kill := exec.CommandContext(stop, filepath.Join(root, "System32", "taskkill.exe"), "/T", "/F", "/PID", strconv.Itoa(cmd.Process.Pid))
	if err := kill.Run(); err != nil {
		return errors.Join(ctx.Err(), fmt.Errorf("firstrun: stop command tree with taskkill: %w", err))
	}
	return errors.Join(ctx.Err(), <-done)
}

// The login-shell probe expects POSIX startup files and a dedicated fd 3.
// An empty answer means no shell result. Windows setup needs a native probe.
func runLoginShell(context.Context, string, []string, time.Duration) (string, error) {
	return "", errors.New("firstrun: POSIX login-shell probe is unsupported on Windows")
}
