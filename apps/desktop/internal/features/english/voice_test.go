package english

import (
	"context"
	"os"
	"strings"
	"testing"
	"time"

	"heya/apps/desktop/internal/heyaapi"
)

// A reading stopped before its audio came is not the Mac failing: after
// Stop (a new screen, a new reading) the page keeps its voice line quiet.
func TestVoiceStopIsNotAFailure(t *testing.T) {
	started := make(chan struct{})
	v := newVoice(func(ctx context.Context, _ string) ([]byte, error) {
		close(started)
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-time.After(5 * time.Second):
			return []byte("m4a"), nil
		}
	})
	t.Cleanup(func() { _ = os.RemoveAll(v.dir) })
	v.play = func(context.Context, string) error { return nil }
	done := make(chan bool, 1)
	go func() { done <- v.Say("Hi there", "1", 1) }()
	<-started
	time.Sleep(100 * time.Millisecond)
	v.Stop()
	if <-done {
		t.Fatal("a stopped reading reported reading to the end")
	}
	if v.Failed() {
		t.Fatal("stopping counted as the voice failing")
	}
}

// A real request error (a timeout, the service answering 502) still shows
// the page's line, even after a stop left it quiet.
func TestVoiceRealErrorIsAFailure(t *testing.T) {
	v := newVoice(func(ctx context.Context, _ string) ([]byte, error) {
		<-ctx.Done()
		return nil, ctx.Err()
	})
	t.Cleanup(func() { _ = os.RemoveAll(v.dir) })
	v.play = func(context.Context, string) error { return nil }
	done := make(chan bool, 1)
	go func() { done <- v.Say("Hi there", "1", 1) }()
	time.Sleep(100 * time.Millisecond)
	v.Stop()
	<-done
	if v.Failed() {
		t.Fatal("stopping counted as the voice failing")
	}
	// The next reading meets a real error: the page says so.
	v.get = func(context.Context, string) ([]byte, error) {
		return nil, &heyaapi.Error{Status: 502, Code: "plugin-down"}
	}
	if v.Say("Hi there", "1", 1) || !v.Failed() {
		t.Fatal("a failed fetch reads")
	}
}

// A reading an older one's late failure must not undo a newer reading's
// success: the page shows what the reading now being read actually met.
func TestVoiceLateFailureOfAnOldReading(t *testing.T) {
	started, release := make(chan struct{}), make(chan struct{})
	v := newVoice(func(_ context.Context, path string) ([]byte, error) {
		switch {
		case strings.Contains(path, "Slow"):
			close(started)
			<-release
			return nil, &heyaapi.Error{Status: 502, Code: "plugin-down"}
		case strings.Contains(path, "Boom"):
			return nil, &heyaapi.Error{Status: 502, Code: "plugin-down"}
		}
		return []byte("m4a"), nil
	})
	t.Cleanup(func() { _ = os.RemoveAll(v.dir) })
	v.play = func(context.Context, string) error { return nil }
	if v.Say("Boom", "1", 1) || !v.Failed() {
		t.Fatal("a failed fetch reads")
	}
	old := make(chan bool, 1)
	go func() { old <- v.Say("Slow words", "1", 1) }()
	<-started
	if !v.Say("Hi there", "1", 1) || v.Failed() {
		t.Fatal("the new reading's success did not clear the old failure")
	}
	close(release)
	if <-old {
		t.Fatal("the old reading reported reading to the end")
	}
	if v.Failed() {
		t.Fatal("the old reading's late failure hid the new reading's success")
	}
}
