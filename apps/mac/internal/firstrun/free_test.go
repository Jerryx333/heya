package firstrun

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

//: no AI of their own. The guide installs Claude Code, waits for 小浣熊 to
// be installed and signed in, starts heya on the free source (no key passed),
// and is done only once `heya free probe` changed a file.
func TestGuideOnTheFreeSourceWaitsForTheSignInThenTriesARealTask(t *testing.T) {
	m := newMac(t, "Applications")
	app := filepath.Join(m.root, "商汤小浣熊.app")
	m.guide.o.FreeApp = app
	ctx := context.Background()
	m.guide.Begin(ctx)
	m.until("waits for a choice", func(s Snapshot) bool { return s.Step == Choose })
	m.guide.ChooseFree(ctx)
	m.until("waits for 小浣熊", func(s Snapshot) bool { return s.Step == Login && s.Free && !s.FreeApp && !s.FreeSigned })
	write(t, app+"/Contents/Info.plist", "", 0o644)
	m.until("sees it installed", func(s Snapshot) bool { return s.FreeApp && !s.FreeSigned })
	auth := filepath.Join(m.home, Xhz.auth)
	write(t, auth, `{"access_token":""}`, 0o600)
	time.Sleep(60 * time.Millisecond)
	if s := m.guide.Snapshot(); s.FreeSigned || s.Step != Login {
		t.Fatalf("an empty sign-in is none: %+v", s)
	}
	write(t, auth, `{"access_token":"tok-not-passed-on"}`, 0o600)
	select {
	case <-m.done:
	case <-time.After(10 * time.Second):
		t.Fatalf("heya never started: %+v", m.guide.Snapshot())
	}
	s := m.guide.Snapshot()
	if s.Step != Done || s.Error != "" || !s.Free || s.API || !s.FixedFree || s.Signed[Claude] || !s.Have["claude"] {
		t.Fatalf("done on the free source: %+v", s)
	}
	args, _ := os.ReadFile(filepath.Join(m.home, ".init-args"))
	if !strings.Contains(string(args), "--agent\nclaude\n--free\nxhz\n") || strings.Contains(string(args), "tok-") || strings.Contains(string(args), "--api-key-stdin") {
		t.Fatalf("heya init's words: %q", args)
	}
	if _, err := os.Stat(filepath.Join(m.home, ".probed")); err != nil {
		t.Fatal("the real task never ran")
	}
}

// A probe that fails says the bridge's words; 重试 runs it again on the free
// source, and a guide left halfway keeps to it.
func TestGuideOnTheFreeSourceSaysWhyTheTryFailedAndRetries(t *testing.T) {
	m := newMac(t, "Applications")
	app := filepath.Join(m.root, "商汤小浣熊.app")
	m.guide.o.FreeApp = app
	write(t, app+"/Contents/Info.plist", "", 0o644)
	write(t, filepath.Join(m.home, Xhz.auth), `{"access_token":"tok"}`, 0o600)
	write(t, filepath.Join(m.fakes, "probe.fail"), "", 0o644)
	ctx := context.Background()
	m.guide.Begin(ctx)
	m.until("waits for a choice", func(s Snapshot) bool { return s.Step == Choose })
	m.guide.ChooseFree(ctx)
	s := m.until("fails the try", func(s Snapshot) bool { return s.Error != "" && !s.Running })
	// Heya quit now and opened again: the guide is still needed (codex-sol).
	where := m.guide.o.Where
	write(t, filepath.Join(m.home, "Library", "LaunchAgents", "ai.heya.daemon.plist"), "", 0o644)
	if !Needed(where) {
		t.Fatal("a free source whose try failed is set up")
	}
	if !strings.Contains(s.Error, "试一下没通过：小浣熊的登录失效了") || s.Step == Done {
		t.Fatalf("the bridge's words: %+v", s)
	}
	_ = os.Remove(filepath.Join(m.fakes, "probe.fail"))
	m.guide.Retry(ctx)
	select {
	case <-m.done:
	case <-time.After(10 * time.Second):
		t.Fatalf("never done on retry: %+v", m.guide.Snapshot())
	}
	if s := m.guide.Snapshot(); !s.Free || s.Error != "" {
		t.Fatalf("retried on the free source: %+v", s)
	}
	if Needed(where) {
		t.Fatal("still needed once the try passed")
	}
	// Heya opened again later: heya's config is on the free source, so is the guide.
	again := New(m.guide.o)
	again.Begin(ctx)
	deadline := time.Now().Add(5 * time.Second)
	for s := again.Snapshot(); !s.FixedFree || !s.Free; s = again.Snapshot() {
		if time.Now().After(deadline) {
			t.Fatalf("kept to the free source: %+v", s)
		}
		time.Sleep(10 * time.Millisecond)
	}
	again.Back()
}
