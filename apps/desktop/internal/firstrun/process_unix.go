//go:build !windows

package firstrun

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"time"
)

// stopWait is how long a stopped command's group has after SIGTERM before
// what is left of it is killed.
const stopWait = 3 * time.Second

// exec runs cmd to its end in a process group of its own. Stopped (ctx
// done), the group is told to stop (SIGTERM), what is left after stopWait
// is killed, and exec returns only then: nothing cmd started writes on while
// the guide goes ahead or tries again (codex-sol). An anchor holds the
// group: a cat of ours, reaped last, so the group's number is nobody else's
// for as long as it may be signalled.
func (g *Guide) exec(ctx context.Context, cmd *exec.Cmd) error {
	if err := ctx.Err(); err != nil {
		return err // stopped already: nothing starts
	}
	anchor := exec.Command("/bin/cat")
	anchor.Env = []string{}
	anchor.SysProcAttr = newGroup()
	hold, err := anchor.StdinPipe()
	if err != nil {
		return err
	}
	if err := anchor.Start(); err != nil {
		return err
	}
	group := anchor.Process.Pid
	defer func() {
		_ = hold.Close() // the cat's end of input: it goes, and is reaped
		_ = anchor.Wait()
	}()
	cmd.SysProcAttr = joinGroup(group)
	if err := cmd.Start(); err != nil {
		return err
	}
	done := make(chan error, 1)
	go func() { done <- cmd.Wait() }()
	if afterStart != nil {
		afterStart(cmd)
	}
	ended := false
	select {
	case err = <-done:
		ended = true
	case <-ctx.Done():
	}
	// Ended of itself and not stopped: what it left (a service it started) stays.
	if ctx.Err() == nil {
		if errors.Is(err, exec.ErrWaitDelay) {
			return nil // it ended well; something it left holds the output
		}
		return err
	}
	// Stopped, even as it ended (select takes either when both are ready).
	_ = syscall.Kill(-group, syscall.SIGTERM)
	if !ended {
		select {
		case <-done:
			ended = true
		case <-time.After(stopWait):
		}
	}
	// Also what outlived cmd paying no heed; again for a child forked meanwhile.
	_ = syscall.Kill(-group, syscall.SIGKILL)
	if !ended {
		<-done
	}
	_ = syscall.Kill(-group, syscall.SIGKILL)
	return ctx.Err()
}

// runLoginShell is shellSay with the environment the shell starts from and how
// long it may take.
func runLoginShell(ctx context.Context, script string, env []string, timeout time.Duration) (string, error) {
	shell := os.Getenv("SHELL")
	if !filepath.IsAbs(shell) {
		shell = "/bin/zsh"
	}
	ask, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	read, write, err := os.Pipe()
	if err != nil {
		return "", err
	}
	defer read.Close()
	cmd := exec.Command(shell, "-l", "-i", "-c", script, "heya-ask")
	cmd.Env = env
	cmd.ExtraFiles = []*os.File{write}
	cmd.SysProcAttr = newGroup()
	if err := cmd.Start(); err != nil {
		_ = write.Close()
		return "", err
	}
	_ = write.Close()
	got := make(chan string, 1)
	go func() {
		var out strings.Builder
		buf := make([]byte, 4096)
		for out.Len() < 64*1024 {
			n, err := read.Read(buf)
			out.Write(buf[:n])
			if err != nil {
				break
			}
		}
		got <- out.String()
	}()
	exited := make(chan struct{})
	go func() { _ = cmd.Wait(); close(exited) }()
	// The shell and all it started go once it said, or once the time is up: a
	// startup that closes fd 3 and stays, or a job it left holding fd 3, is not
	// waited for (codex-sol).
	defer func() {
		_ = syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
		<-exited
	}()
	var out string
	select {
	case out = <-got:
	case <-ask.Done():
		return "", ask.Err()
	}
	for _, line := range strings.Split(out, "\n") {
		if path, ok := strings.CutPrefix(line, pathMark); ok {
			return path, nil
		}
	}
	return "", nil
}
