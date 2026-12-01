package english

import (
	"context"
	"errors"
	"image/png"
	"os"
	"path/filepath"
	"testing"

	"github.com/egoist/mygo/ui"
	"heya/apps/desktop/internal/heyaapi"
)

func TestVoiceGuideStates(t *testing.T) {
	for _, tc := range []struct {
		name, body string
		err        error
		shown      bool
	}{
		{"missing", `{"voice":"Samantha","premium":false}`, nil, true},
		{"installed", `{"voice":"Ava (Premium)","premium":true}`, nil, false},
		{"other-premium", `{"voice":"Zoe (Premium)","premium":false}`, nil, true},
		{"enhanced", `{"voice":"Ava (Enhanced)","premium":false}`, nil, true},
		{"old-service", ``, &heyaapi.Error{Status: 404}, false},
		{"offline", ``, errors.New("offline"), false},
		{"malformed", `{`, nil, false},
		{"missing-field", `{"voice":"Samantha"}`, nil, false},
		{"empty-voice", `{"voice":"","premium":false}`, nil, false},
		{"inconsistent", `{"voice":"Samantha","premium":true}`, nil, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			m, p, col := widePage()
			m.fc.Get = func(_ context.Context, path string) ([]byte, error) {
				if path != "/api/audio/voice" {
					t.Fatalf("unexpected path: %s", path)
				}
				return []byte(tc.body), tc.err
			}
			m.RefreshVoice()
			tt := ui.NewTester(func(c *ui.Context) { p.entry(c, col) }, 420, 1000)
			tt.Frame()
			tt.Frame()
			if tt.HasText(zh.VoiceGuideTitle) != tc.shown {
				t.Fatal(tt.Texts())
			}
			if m.Phase != Entry || m.Failure != nil {
				t.Fatal("voice check affected practice")
			}
		})
	}
}

func TestVoiceGuideDismissAndSettingsLink(t *testing.T) {
	m, p, col := widePage()
	m.UseSettings(filepath.Join(t.TempDir(), "english.json"))
	m.fc.Get = func(context.Context, string) ([]byte, error) {
		return []byte(`{"voice":"Samantha","premium":false}`), nil
	}
	m.RefreshVoice()
	tt := ui.NewTester(func(c *ui.Context) { p.entry(c, col) }, 420, 1000)
	tt.Frame()
	tt.Frame()
	tt.Click(zh.VoiceGuideOpen)
	if urls := tt.OpenedURLs(); len(urls) != 1 || urls[0] != spokenContentURL {
		t.Fatal(urls)
	}
	tt.Click(zh.VoiceGuideDismiss)
	tt.Frame()
	if tt.HasText(zh.VoiceGuideTitle) || !LoadSettings(m.settingsFile).HideVoiceGuide {
		t.Fatal("dismissal not kept")
	}
	m.RefreshVoice()
	tt.Frame()
	if tt.HasText(zh.VoiceGuideTitle) {
		t.Fatal("refresh ignored dismissal")
	}
	if LoadSettings("").HideVoiceGuide {
		t.Fatal("old settings must show guide")
	}
}

func TestVoiceGuideRefreshOnReturn(t *testing.T) {
	m, p, col := widePage()
	installed, calls := false, 0
	get := m.fc.Get
	m.fc.Get = func(ctx context.Context, path string) ([]byte, error) {
		if path != "/api/audio/voice" {
			return get(ctx, path)
		}
		calls++
		if installed {
			return []byte(`{"voice":"Ava (Premium)","premium":true}`), nil
		}
		return []byte(`{"voice":"Samantha","premium":false}`), nil
	}
	// Use the page's real lifecycle, then the tester's window focus events.
	p.Shown()
	defer p.Hidden()
	tt := ui.NewTester(func(c *ui.Context) { p.View(c, col) }, 420, 1000)
	tt.Frame()
	tt.Frame()
	if calls != 1 || !tt.HasText(zh.VoiceGuideTitle) {
		t.Fatal(calls, tt.Texts())
	}
	tt.SetWindowActive(false)
	tt.Frame()
	installed = true
	tt.SetWindowActive(true)
	tt.Frame()
	tt.Frame()
	if calls != 2 || tt.HasText(zh.VoiceGuideTitle) {
		t.Fatal(calls, tt.Texts())
	}
	p.Hidden()
	installed = false
	p.Shown()
	tt.Frame()
	tt.Frame()
	if calls != 3 || !tt.HasText(zh.VoiceGuideTitle) {
		t.Fatal(calls, tt.Texts())
	}
}

func TestVoiceGuideLateResponseAndError(t *testing.T) {
	m, _, _ := widePage()
	var jobs, updates []func()
	m.fc.Run = func(fn func()) { jobs = append(jobs, fn) }
	m.fc.Update = func(fn func()) { updates = append(updates, fn) }
	body := `{"voice":"Samantha","premium":false}`
	m.fc.Get = func(context.Context, string) ([]byte, error) { return []byte(body), nil }
	m.RefreshVoice() // jobs[0] goes in flight
	jobs[0]()
	body = `{"voice":"Ava (Premium)","premium":true}`
	m.RefreshVoice() // still in flight: coalesced into one follow-up, no new job now
	if len(jobs) != 1 {
		t.Fatal("in-flight refresh was not coalesced", len(jobs))
	}
	updates[0]() // applies Samantha and schedules the single follow-up
	if len(jobs) != 2 {
		t.Fatal("coalesced follow-up not scheduled", len(jobs))
	}
	jobs[1]()
	updates[1]() // follow-up picks up the latest voice
	if m.voiceStatus == nil || !m.voiceStatus.Premium {
		t.Fatal("follow-up did not pick up latest voice")
	}
	m.fc.Get = func(context.Context, string) ([]byte, error) { return nil, &heyaapi.Error{Status: 404} }
	m.RefreshVoice()
	jobs[2]()
	updates[2]()
	if m.voiceStatus != nil {
		t.Fatal("error retained stale guide")
	}
}

// A slow voice response must not let repeated blur/activate stack up checks:
// at most one is in flight, and a burst of triggers during it yields at most
// one follow-up (review of).
func TestVoiceGuideCoalescesRepeatedFocus(t *testing.T) {
	m, p, col := widePage()
	var jobs, updates []func()
	m.fc.Run = func(fn func()) { jobs = append(jobs, fn) }
	m.fc.Update = func(fn func()) { updates = append(updates, fn) }
	m.fc.Get = func(context.Context, string) ([]byte, error) {
		return []byte(`{"voice":"Samantha","premium":false}`), nil
	}
	// Arm focus tracking so the first active frame starts a check, without
	// Shown()'s other jobs muddying the queue.
	p.voiceFocusKnown, p.voiceFocused = true, false
	tt := ui.NewTester(func(c *ui.Context) { p.View(c, col) }, 420, 1000)
	tt.Frame()
	if m.voiceCheck != 1 || len(jobs) != 1 {
		t.Fatalf("first focus did not start one check: check=%d jobs=%d", m.voiceCheck, len(jobs))
	}
	// Blur and reactivate repeatedly while the response is still slow.
	for i := 0; i < 20; i++ {
		tt.SetWindowActive(false)
		tt.Frame()
		tt.SetWindowActive(true)
		tt.Frame()
	}
	if m.voiceCheck != 1 || len(jobs) != 1 {
		t.Fatalf("repeated focus stacked up checks: check=%d jobs=%d", m.voiceCheck, len(jobs))
	}
	// The in-flight response lands; exactly one follow-up runs, then it stops.
	jobs[0]()
	updates[0]()
	if m.voiceCheck != 2 || len(jobs) != 2 {
		t.Fatalf("want one coalesced follow-up: check=%d jobs=%d", m.voiceCheck, len(jobs))
	}
	jobs[1]()
	updates[1]()
	if m.voiceCheck != 2 {
		t.Fatalf("follow-up started another check: check=%d", m.voiceCheck)
	}
}

func TestVoiceGuideShots(t *testing.T) {
	dir := os.Getenv("HEYA_SHOT")
	if dir == "" {
		t.Skip("HEYA_SHOT unset")
	}
	m, p, col := widePage()
	m.fc.Get = func(context.Context, string) ([]byte, error) {
		return []byte(`{"voice":"Samantha","premium":false}`), nil
	}
	m.RefreshVoice()
	tt := ui.NewTester(func(c *ui.Context) { p.entry(c, col) }, 420, 1000)
	tt.Frame()
	tt.Frame()
	if !tt.HasText(zh.VoiceGuideCurrent("Samantha")) || !tt.HasText(zh.VoiceGuideOpen) {
		t.Fatal(tt.Texts())
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	f, err := os.Create(filepath.Join(dir, "english-ava-guide.png"))
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	if err = png.Encode(f, tt.Image()); err != nil {
		t.Fatal(err)
	}
}

func TestVoiceGuideEnglish(t *testing.T) {
	englishLocale(t)
	m, p, col := widePage()
	m.fc.Get = func(context.Context, string) ([]byte, error) {
		return []byte(`{"voice":"Samantha","premium":false}`), nil
	}
	m.RefreshVoice()
	tt := ui.NewTester(func(c *ui.Context) { p.entry(c, col) }, 420, 1000)
	tt.SetLocale("en")
	tt.Frame()
	tt.Frame()
	for _, want := range []string{en.VoiceGuideTitle, en.VoiceGuideCurrent("Samantha"), en.VoiceGuideOpen, en.VoiceGuideDismiss} {
		if !tt.HasText(want) {
			t.Fatal(want, tt.Texts())
		}
	}
}

func TestVoiceCacheChangesWithInstalledVoice(t *testing.T) {
	gets := 0
	v := newVoice(func(context.Context, string) ([]byte, error) { gets++; return []byte("audio"), nil })
	t.Cleanup(func() { _ = os.RemoveAll(v.dir) })
	v.useVoice("Samantha")
	old, err := v.file(context.Background(), "Hello.", "1")
	if err != nil {
		t.Fatal(err)
	}
	v.useVoice("Samantha")
	same, err := v.file(context.Background(), "Hello.", "1")
	if err != nil || old != same || gets != 1 {
		t.Fatal("unchanged voice lost cache", err, gets)
	}
	ctx, _ := v.begin()
	v.useVoice("Ava (Premium)")
	if ctx.Err() == nil {
		t.Fatal("old reading was not cancelled")
	}
	fresh, err := v.file(context.Background(), "Hello.", "1")
	if err != nil || fresh == old || gets != 2 {
		t.Fatal("installed voice reused old audio", err, gets)
	}
}

func TestVoiceCacheDropsLatePreload(t *testing.T) {
	started, release := make(chan struct{}), make(chan struct{})
	gets := 0
	v := newVoice(func(context.Context, string) ([]byte, error) {
		gets++
		if gets == 1 {
			close(started)
			<-release
		}
		return []byte("audio"), nil
	})
	t.Cleanup(func() { _ = os.RemoveAll(v.dir) })
	v.useVoice("Samantha")
	done := make(chan error, 1)
	go func() { _, err := v.file(context.Background(), "Hello.", "1"); done <- err }()
	<-started
	v.useVoice("Ava (Premium)")
	close(release)
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	if _, err := v.file(context.Background(), "Hello.", "1"); err != nil || gets != 2 {
		t.Fatal("late old preload polluted new voice cache", err, gets)
	}
}
