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

// Standby is which Mac runs heya now (the owner's heya-standby script): one Mac is home,
// the other takes over by hand when it is down. Settings shows it and can make
// this Mac the main one. It reads the local script, not heya, so it works when
// heya is down too, which is when it is needed.
type Standby struct {
	This          string `json:"this"`
	Peer          string `json:"peer"`
	Main          string `json:"main"`
	ThisRuns      bool   `json:"thisRuns"`
	PeerReachable bool   `json:"peerReachable"`
	PeerRuns      bool   `json:"peerRuns"`
	// SyncedAt is how fresh this Mac's copy of the other's heya is, "" if none.
	SyncedAt string `json:"syncedAt"`
}

// StandbyView is the settings section's state.
type StandbyView struct {
	// Status is nil until read, or when this Mac has no standby script.
	Status *Standby
	// Missing is set when the script is not installed here.
	Missing bool
	// Switching is set while this Mac is being made the main one.
	Switching bool
	// Result is the last switch's closing lines; Failed if it did not work.
	Result string
	Failed bool
}

// StandbyRun runs heya-standby with args and returns its combined output.
type StandbyRun func(ctx context.Context, args ...string) ([]byte, error)

var errNoStandby = errors.New("heya-standby not installed")

func runStandby(ctx context.Context, args ...string) ([]byte, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return nil, err
	}
	script := filepath.Join(home, ".local", "bin", "heya-standby")
	if _, err := os.Stat(script); err != nil {
		return nil, errNoStandby
	}
	cmd := exec.CommandContext(ctx, "/bin/bash", append([]string{script}, args...)...)
	// Not the App's own HC_* scope (memory: an App opened from a task inherits it).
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

// RefreshStandby reads which Mac runs heya.
func (s *State) RefreshStandby(ctx context.Context) {
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	out, err := s.deps.Standby(ctx, "status", "--json")
	if ctx.Err() != nil {
		return
	}
	var status Standby
	missing := errors.Is(err, errNoStandby) || (err != nil && err.Error() == errNoStandby.Error())
	ok := err == nil && json.Unmarshal(bytes.TrimSpace(out), &status) == nil && status.This != ""
	s.mu.Lock()
	s.standby.Missing = missing
	if ok {
		s.standby.Status = &status
	} else if missing {
		s.standby.Status = nil
	}
	s.mu.Unlock()
	s.changed()
}

// MakeMain makes this Mac the one that runs heya: on the standby a takeover, on
// the home Mac a handback run over there (or taking heya back when the standby is down).
func (s *State) MakeMain(ctx context.Context) { s.switchMain(ctx, "takeover") }

// HandOver makes the other Mac the one that runs heya, from the one that runs it now.
func (s *State) HandOver(ctx context.Context) { s.switchMain(ctx, "handover") }

// switchMain runs one switch at a time and reads the status again when done.
func (s *State) switchMain(ctx context.Context, command string) {
	s.mu.Lock()
	if s.standby.Switching {
		s.mu.Unlock()
		return
	}
	s.standby.Switching, s.standby.Result, s.standby.Failed = true, "", false
	s.mu.Unlock()
	s.changed()
	run, cancel := context.WithTimeout(ctx, 10*time.Minute)
	out, err := s.deps.Standby(run, command)
	cancel()
	s.mu.Lock()
	s.standby.Switching = false
	s.standby.Result, s.standby.Failed = lastLines(string(out), 3), err != nil
	s.mu.Unlock()
	s.changed()
	s.RefreshStandby(ctx)
}

// lastLines keeps the script's closing lines, without its "[standby …]" stamps.
func lastLines(text string, n int) string {
	var lines []string
	for _, line := range strings.Split(strings.TrimSpace(text), "\n") {
		line = strings.TrimSpace(line)
		if i := strings.Index(line, "] "); strings.HasPrefix(line, "[standby ") && i > 0 {
			line = line[i+2:]
		}
		if line != "" {
			lines = append(lines, line)
		}
	}
	if len(lines) > n {
		lines = lines[len(lines)-n:]
	}
	return strings.Join(lines, "\n")
}
