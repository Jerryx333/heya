package appstate

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

// XhzPool is where the 小浣熊 seat's account pool runs:
// normally on one Mac, the other reaching it through an SSH tunnel and keeping
// a daily copy of its accounts to start a pool of its own when that Mac is down.
// Like Standby it reads a local script, not heya.
type XhzPool struct {
	// Mode is remote (through the tunnel), local (this Mac's stand-in pool),
	// home (the Mac the pool lives on) or none.
	Mode    string `json:"mode"`
	Host    string `json:"host"`
	Healthy bool   `json:"healthy"`
	// Accounts is how many accounts this Mac holds; SyncedAt when they were
	// last copied over, "" if never.
	Accounts int    `json:"accounts"`
	SyncedAt string `json:"syncedAt"`
}

// XhzPoolView is the settings section's state.
type XhzPoolView struct {
	// Status is nil until read, or when this Mac has no switch script.
	Status    *XhzPool
	Missing   bool
	Switching bool
	// Result is the last switch's output; Failed if it did not work.
	Result string
	Failed bool
}

// XhzPoolRun runs xhz-pool with args and returns its combined output.
type XhzPoolRun func(ctx context.Context, args ...string) ([]byte, error)

var errNoXhzPool = errors.New("xhz-pool not installed")

func runXhzPool(ctx context.Context, args ...string) ([]byte, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return nil, err
	}
	script := filepath.Join(home, ".local", "bin", "xhz-pool")
	if _, err := os.Stat(script); err != nil {
		return nil, errNoXhzPool
	}
	cmd := exec.CommandContext(ctx, "/usr/bin/python3", append([]string{"-B", script}, args...)...)
	env := []string{}
	for _, kv := range os.Environ() {
		if !strings.HasPrefix(kv, "HC_") {
			env = append(env, kv)
		}
	}
	cmd.Env = env
	var out bytes.Buffer
	cmd.Stdout, cmd.Stderr = &out, &out
	err = cmd.Run()
	return out.Bytes(), err
}

// RefreshXhzPool reads where the 小浣熊 pool runs.
func (s *State) RefreshXhzPool(ctx context.Context) {
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	out, err := s.deps.XhzPool(ctx, "status")
	if ctx.Err() != nil {
		return
	}
	var status XhzPool
	missing := errors.Is(err, errNoXhzPool) || (err != nil && err.Error() == errNoXhzPool.Error())
	ok := err == nil && json.Unmarshal(bytes.TrimSpace(out), &status) == nil && status.Mode != ""
	s.mu.Lock()
	s.xhzPool.Missing = missing
	if ok {
		s.xhzPool.Status = &status
	} else if missing {
		s.xhzPool.Status = nil
	}
	s.mu.Unlock()
	s.changed()
}

// SwitchXhzPool runs the pool on this Mac (local) or goes back to the other
// Mac's (remote), one switch at a time, and reads the status again when done.
func (s *State) SwitchXhzPool(ctx context.Context, mode string) {
	s.mu.Lock()
	if s.xhzPool.Switching {
		s.mu.Unlock()
		return
	}
	s.xhzPool.Switching, s.xhzPool.Result, s.xhzPool.Failed = true, "", false
	s.mu.Unlock()
	s.changed()
	run, cancel := context.WithTimeout(ctx, 3*time.Minute)
	out, err := s.deps.XhzPool(run, mode)
	cancel()
	s.mu.Lock()
	s.xhzPool.Switching = false
	s.xhzPool.Failed = err != nil
	s.xhzPool.Result = ""
	if err != nil {
		s.xhzPool.Result = lastLines(string(out), 2)
	}
	s.mu.Unlock()
	s.changed()
	s.RefreshXhzPool(ctx)
}
