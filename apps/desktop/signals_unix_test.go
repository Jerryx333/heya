//go:build !windows && !js

package main

import (
	"log/slog"
	"strings"
	"syscall"
	"testing"
	"time"
)

// lines is a log that hands each line over as it is written.
type lines chan string

func (l lines) Write(p []byte) (int, error) { l <- string(p); return len(p), nil }

// TestSIGHUPIgnored: a SIGHUP leaves the App running, with a line in its
// log; it ended it with no word.
func TestSIGHUPIgnored(t *testing.T) {
	log := make(lines, 4)
	a := &App{log: slog.New(slog.NewTextHandler(log, nil))}
	a.onSignals()
	if err := syscall.Kill(syscall.Getpid(), syscall.SIGHUP); err != nil {
		t.Fatal(err)
	}
	select {
	case line := <-log:
		if !strings.Contains(line, "SIGHUP ignored") {
			t.Fatalf("logged %q", line)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("no line for the SIGHUP")
	}
}
