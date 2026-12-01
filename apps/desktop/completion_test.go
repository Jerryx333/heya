package main

import (
	"context"
	"os"
	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
	"strings"
	"testing"
	"time"
	"unicode/utf8"

	"github.com/egoist/mygo/ui"
)

func TestCompletionMatchingAndRanking(t *testing.T) {
	now := time.Date(2026, 10, 29, 12, 0, 0, 0, time.UTC)
	h := completionHistory{}
	h.replace("chat", []completionMessage{
		{"hijinks", now.Add(-time.Hour).UnixMilli()}, {"hijinks", now.Add(-2 * time.Hour).UnixMilli()},
		{"hi there", now.UnixMilli()}, {"hi old", now.Add(-31 * 24 * time.Hour).UnixMilli()}, {"你好世界🌏", now.UnixMilli()},
	})
	for _, tc := range []struct{ prefix, want string }{
		{"hi", "jinks"}, {"hij", "inks"}, {"hi ", "there"}, {"HI", ""}, {"", ""}, {" \n", ""}, {"hijinks", ""}, {"x", ""}, {"你好", "世界🌏"},
	} {
		if got := h.suggest(tc.prefix, now); got != tc.want {
			t.Errorf("%q: %q, want %q", tc.prefix, got, tc.want)
		}
	}
	h.replace("chat", []completionMessage{{"hi a", now.Add(-time.Hour).UnixMilli()}, {"hi b", now.UnixMilli()}})
	if got := h.suggest("hi", now); got != " b" {
		t.Fatalf("recency: %q", got)
	}
	h.replace("chat", []completionMessage{{"hi b", now.UnixMilli()}, {"hi a", now.UnixMilli()}})
	if got := h.suggest("hi", now); got != " a" {
		t.Fatalf("stable tie: %q", got)
	}
}

func TestCompletionState(t *testing.T) {
	now := time.Now()
	h := completionHistory{}
	h.replace("chat", []completionMessage{{"你好世界🌏", now.UnixMilli()}})
	for _, tc := range []struct {
		name               string
		start, end         int
		composing, enabled bool
		want               string
	}{
		{"end", 2, 2, false, true, "世界🌏"}, {"selection", 0, 2, false, true, ""},
		{"middle", 1, 1, false, true, ""}, {"marked", 2, 2, true, true, ""}, {"disabled", 2, 2, false, false, ""},
	} {
		s := completionState{}
		s.update(&h, "你好", tc.start, tc.end, tc.composing, tc.enabled, now)
		if s.suffix != tc.want {
			t.Errorf("%s: %q", tc.name, s.suffix)
		}
	}
	s := completionState{}
	s.update(&h, "你好", 2, 2, false, true, now)
	if _, ok := s.accept("你好吗"); ok {
		t.Fatal("accepted stale suggestion")
	}
	text, ok := s.accept("你好")
	if !ok || text != "你好世界🌏" || s.caret != utf8.RuneCountInString(text) {
		t.Fatalf("accept: %q / %d", text, s.caret)
	}
	s.dismissed = true
	s.update(&h, "你好", 2, 2, false, true, now)
	if s.suffix != "" {
		t.Fatal("Escape did not stick")
	}
	s.update(&h, "你好世", 3, 3, false, true, now)
	if s.suffix != "界🌏" {
		t.Fatal("typing did not refresh")
	}
}

func TestCompletionHistorySources(t *testing.T) {
	now := time.Now()
	h := completionHistory{}
	s := appstate.Snapshot{Connection: appstate.Connected, Events: []heyaapi.Event{
		{ID: 1, Kind: "in", Via: "app", Text: "hi owner", CreatedAt: now.UnixMilli()},
		{ID: 2, Kind: "out", Text: "hi reply", CreatedAt: now.UnixMilli()},
		{ID: 3, Kind: "in", Via: "schedule", Text: "hi job", CreatedAt: now.UnixMilli()},
		{ID: 4, Kind: "in", Via: "discord", Text: "hi withdrawn", CreatedAt: now.UnixMilli()}, {ID: 5, Kind: "withdrawn", EventID: 4},
	}}
	h.observe(s)
	h.observe(s)
	if len(h.sources["chat"]) != 1 || h.suggest("hi", now) != " owner" {
		t.Fatalf("sources: %+v", h.sources)
	}
	s.Connection = appstate.Unpaired
	h.observe(s)
	if len(h.sources) != 0 {
		t.Fatal("history survived unpair")
	}
}

func completionFixture(t *testing.T) (*App, *ui.Tester, *string) {
	t.Helper()
	a := &App{now: time.Now}
	a.completionHistory.replace("chat", []completionMessage{{"hijinks", time.Now().Add(-time.Second).UnixMilli()}, {"你好世界🌏", time.Now().Add(-time.Second).UnixMilli()}})
	draft := new(string)
	tt := ui.NewTester(func(c *ui.Context) {
		kit.UsePalette(c)
		ui.Column(c).Fill().Background(kit.Colors(c.Theme().Dark).Ground).Padding(20).Bind(&a.blur).Children(func() {
			a.composerView(c, composer{draft: draft, minLines: 2, maxLines: 4, enabled: true, autoFocus: true, send: func(string, []string) {}})
			ui.Button(c, "Next")
		})
	}, 620, 200)
	return a, tt, draft
}

func TestComposerCompletionKeysAndIME(t *testing.T) {
	for _, key := range []ui.Key{ui.KeyTab, ui.KeyRight} {
		t.Run(map[ui.Key]string{ui.KeyTab: "Tab", ui.KeyRight: "Right"}[key], func(t *testing.T) {
			a, tt, draft := completionFixture(t)
			tt.Type("hi")
			if a.completionFor(draft).suffix != "jinks" {
				t.Fatal("no ghost")
			}
			tt.Key(0, key)
			if *draft != "hijinks" || !typing(tt) {
				t.Fatalf("accept: %q", *draft)
			}
			tt.Type("!")
			if *draft != "hijinks!" {
				t.Fatalf("caret not at end: %q", *draft)
			}
		})
	}
	a, tt, draft := completionFixture(t)
	tt.Type("hi")
	tt.Key(0, ui.KeyEscape)
	if *draft != "hi" || !typing(tt) || a.completionFor(draft).suffix != "" {
		t.Fatal("Escape must dismiss without blur")
	}
	tt.Type("j")
	if a.completionFor(draft).suffix != "inks" {
		t.Fatal("no refresh")
	}
	tt.Compose("ni", 2)
	if a.completionFor(draft).suffix != "" {
		t.Fatal("ghost during composition")
	}
	tt.Key(0, ui.KeyTab)
	tt.Key(0, ui.KeyRight)
	// The underlying editor may commit preedit when Tab changes focus.
	// Compare with that editor's unmodified behavior, not a synthetic IME.
	base, plain, plainDraft := completionFixture(t)
	base.completionHistory = completionHistory{}
	plain.Type("hij")
	plain.Compose("ni", 2)
	plain.Key(0, ui.KeyTab)
	plain.Key(0, ui.KeyRight)
	if *draft != *plainDraft || typing(tt) != typing(plain) {
		t.Fatalf("completion changed IME keys: %q vs %q", *draft, *plainDraft)
	}
	tt.Type("你")
	if a.completionFor(draft).suffix != "" {
		t.Fatal("mismatch should hide ghost")
	}
}

func TestComposerCompletionSelectionAndUnicode(t *testing.T) {
	a, tt, draft := completionFixture(t)
	tt.Type("你好")
	tt.Key(0, ui.KeyTab)
	tt.Type("！")
	if *draft != "你好世界🌏！" {
		t.Fatalf("Unicode caret: %q", *draft)
	}
	tt.Key(ui.Cmd, ui.KeyA)
	tt.Type("hi")
	tt.Key(0, ui.KeyLeft)
	if a.completionFor(draft).suffix != "" {
		t.Fatal("ghost in middle")
	}
	tt.Key(0, ui.KeyRight)
	tt.Key(ui.Shift, ui.KeyLeft)
	if a.completionFor(draft).suffix != "" {
		t.Fatal("ghost over selection")
	}
}

func TestComposerCompletionScreenshot(t *testing.T) {
	h := newTestApp(t, &testAPI{history: heyaapi.HistoryPage{Events: []heyaapi.Event{
		{ID: 100, Kind: "in", Via: "app", Text: "hijinks", CreatedAt: at(-1)},
		{ID: 101, Kind: "out", Type: "reply", Text: "Hi!", CreatedAt: at(-1)},
	}}}, true)
	h.waitReady(t)
	tt := h.chat(t)
	tt.SetDark(true)
	tt.Type("hi")
	if h.a.completionFor(&h.a.chatDraft).suffix != "jinks" {
		t.Fatal("screenshot has no ghost")
	}
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		saveShot(t, tt, dir+"/ghost-completion.png")
	}
}

func TestCompletionHistoryTaskSessionAndBounds(t *testing.T) {
	now := time.Now()
	h := completionHistory{}
	s := appstate.Snapshot{Connection: appstate.Connected,
		Task: &heyaapi.TaskDetail{Task: heyaapi.Task{ID: 7}, Timeline: []heyaapi.TaskTimelineEntry{
			{Kind: "owner", Text: "task owner", At: now.UnixMilli()}, {Kind: "heya", Text: "task reply", At: now.UnixMilli()},
		}},
		Terminal: appstate.TerminalView{ID: "one", MessagesLoaded: true, Messages: []heyaapi.SessionMessage{
			{Role: "owner", Text: "session owner", At: now.UnixMilli()}, {Role: "command", Text: "session command", At: now.UnixMilli()},
		}},
	}
	h.observe(s)
	h.observe(s)
	if h.suggest("task", now) != " owner" || h.suggest("session", now) != " owner" || len(h.sources["task:7"]) != 1 {
		t.Fatalf("task/session: %+v", h.sources)
	}
	messages := make([]completionMessage, completionLimit+1)
	for i := range messages {
		messages[i] = completionMessage{"message", int64(i)}
	}
	h.replace("large", messages)
	if len(h.sources["large"]) != completionLimit || h.sources["large"][0].at != completionLimit {
		t.Fatal("must keep latest messages within limit")
	}
	for i := range 40 {
		h.replace(time.Unix(int64(i), 0).String(), nil)
	}
	if len(h.sources) != 32 || len(h.order) != 32 {
		t.Fatal("sources not bounded")
	}
}

func TestComposerGhostIsPreviewOnly(t *testing.T) {
	a, tt, draft := completionFixture(t)
	tt.Type("hi")
	tt.Command("selectAll")
	tt.Command("copy")
	if tt.Clipboard() != "hi" {
		t.Fatalf("ghost copied: %q", tt.Clipboard())
	}
	tt.Key(0, ui.KeyRight)
	if *draft != "hi" {
		t.Fatal("selection collapse accepted ghost")
	}
	tt.Key(ui.Shift, ui.KeyTab)
	if *draft != "hi" {
		t.Fatal("Shift+Tab accepted ghost")
	}
	// A plain Tab without a match keeps its usual focus navigation.
	a, tt, draft = completionFixture(t)
	tt.Type("unknown")
	tt.Key(0, ui.KeyTab)
	if typing(tt) || *draft != "unknown" {
		t.Fatal("Tab without a match changed behavior")
	}
	a, tt, draft = completionFixture(t)
	tt.Type("hi")
	tt.Key(0, ui.KeyEscape)
	tt.Frame()
	// After dismissal, no painting from the preceding frame may linger.
	dismissed := append([]byte(nil), tt.Image().Pix...)
	a.completionHistory = completionHistory{}
	tt.Frame()
	if string(dismissed) != string(tt.Image().Pix) {
		t.Fatal("ghost remained painted after Escape")
	}
}

func TestComposerHistoryIntegrationAndSend(t *testing.T) {
	api := &testAPI{history: heyaapi.HistoryPage{Events: []heyaapi.Event{
		{ID: 100, Kind: "in", Via: "app", Text: "hijinks", CreatedAt: at(-1)},
	}}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	tt := h.chat(t)
	tt.Type("hi")
	if h.a.completionFor(&h.a.chatDraft).suffix != "jinks" {
		t.Fatal("loaded history not wired to composer")
	}
	tt.Key(0, ui.KeyEnter)
	h.waitUntil(t, "send", func(s appstate.Snapshot) bool {
		api.mu.Lock()
		defer api.mu.Unlock()
		return len(api.sendCalls) > 0
	})
	api.mu.Lock()
	defer api.mu.Unlock()
	if len(api.sendCalls) == 0 || api.sendCalls[0].Text != "hi" {
		t.Fatalf("unaccepted ghost sent: %+v", api.sendCalls)
	}
}

func TestComposerIMEKeysKeepEditorBehavior(t *testing.T) {
	for _, key := range []ui.Key{ui.KeyTab, ui.KeyRight, ui.KeyEscape, ui.KeyEnter} {
		a, tt, draft := completionFixture(t)
		base, plain, plainDraft := completionFixture(t)
		base.completionHistory = completionHistory{}
		for _, ed := range []*ui.Tester{tt, plain} {
			ed.Type("hi")
			ed.Compose("ni", 2)
			ed.Key(0, key)
		}
		if *draft != *plainDraft || typing(tt) != typing(plain) || a.completionFor(draft).suffix != "" {
			t.Errorf("IME key %v: %q vs %q, ghost %q", key, *draft, *plainDraft, a.completionFor(draft).suffix)
		}
	}
}

func TestCompletionHasVisibleSuffix(t *testing.T) {
	now := time.Now()
	h := completionHistory{}
	h.replace("chat", []completionMessage{{"hi\nnext line", now.UnixMilli()}})
	if h.suggest("hi", now) != "" {
		t.Fatal("invisible newline-only preview must not accept a completion")
	}
}

func TestCompletionGuessTypedAlong(t *testing.T) {
	s := completionState{guessFor: "zoom should", guess: " support pinch"}
	for _, tc := range []struct{ text, want string }{
		{"zoom should", " support pinch"}, {"zoom should sup", "port pinch"}, {"zoom should support pinch", ""},
		{"zoom should x", ""}, {"zoom", ""},
	} {
		s.update(&completionHistory{}, tc.text, len(tc.text), len(tc.text), false, true, time.Now())
		if s.suffix != tc.want {
			t.Errorf("%q: %q, want %q", tc.text, s.suffix, tc.want)
		}
	}
}

// The model's guess shows as grey text once typing pauses, Tab takes it,
// and a draft the model was asked about is not asked again.
func TestComposerModelGuess(t *testing.T) {
	prev := suggestDelay
	suggestDelay = 0
	t.Cleanup(func() { suggestDelay = prev })
	api := &testAPI{history: heyaapi.HistoryPage{Events: []heyaapi.Event{
		{ID: 100, Kind: "in", Via: "app", Text: "hijinks", CreatedAt: at(-1)},
	}}, suggest: func(text string) string {
		if text == "svg zoom should support touchpad" {
			return " pinch gestures"
		}
		if text == "long" {
			return strings.Repeat(" and keep the zoom centered on the cursor", 6)
		}
		return ""
	}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.a.dispatch = func(fn func()) { fn() }
	tt := h.chat(t)
	s := h.a.completionFor(&h.a.chatDraft)
	tt.Type("hi")
	tt.Frame()
	if s.suffix != "jinks" || len(api.suggestAsked) != 0 {
		t.Fatalf("history first: %q, asked %q", s.suffix, api.suggestAsked)
	}
	tt.Key(ui.Cmd, ui.KeyA)
	tt.Type("svg zoom should support touchpad")
	tt.Frame()
	if s.suffix != " pinch gestures" {
		t.Fatalf("no guess: %q, asked %q", s.suffix, api.suggestAsked)
	}
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		saveShot(t, tt, dir+"/model-guess.png")
		tt.Key(ui.Cmd, ui.KeyA)
		tt.Type("long")
		tt.Frame()
		saveShot(t, tt, dir+"/model-guess-wrap.png")
		tt.Key(ui.Cmd, ui.KeyA)
		tt.Type("svg zoom should support touchpad")
		tt.Frame()
	}
	asked := len(api.suggestAsked)
	tt.Type(" pi")
	tt.Frame()
	if s.suffix != "nch gestures" || len(api.suggestAsked) != asked {
		t.Fatalf("typed along: %q, asked %d more", s.suffix, len(api.suggestAsked)-asked)
	}
	tt.Key(0, ui.KeyTab)
	if h.a.chatDraft != "svg zoom should support touchpad pinch gestures" {
		t.Fatalf("Tab: %q", h.a.chatDraft)
	}
	tt.Frame()
	if s.suffix != "" {
		t.Fatalf("after accepting: %q", s.suffix)
	}
}

// A question in flight lives while the interface keeps drawing (progress,
// stream frames, the caret): only a new draft cancels it.
func TestComposerGuessSurvivesRedraws(t *testing.T) {
	prev := suggestDelay
	suggestDelay = 0
	t.Cleanup(func() { suggestDelay = prev })
	api := queueTaskAPI()
	api.suggestHold = make(chan struct{})
	api.suggest = func(string) string { return "的日志" }
	h, tt := openQueuedTask(t, api, false)
	h.a.dispatch = func(fn func()) { go fn() } // as in the App: off the UI thread
	focusBox(t, tt)
	tt.Type("帮我看一下昨天")
	asked := func() int { api.mu.Lock(); defer api.mu.Unlock(); return len(api.suggestAsked) }
	for deadline := time.Now().Add(5 * time.Second); asked() == 0; time.Sleep(5 * time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatal("never asked")
		}
	}
	for i := 0; i < 5; i++ {
		h.a.state.HandleFrame(context.Background(), "queue", mustJSON(t, queueFrame(false)))
		tt.Frame()
	}
	api.mu.Lock()
	cancelled, n := api.suggestCancelled, len(api.suggestAsked)
	api.mu.Unlock()
	close(api.suggestHold)
	if cancelled != 0 || n != 1 {
		t.Fatalf("redraws cancelled %d, asked %d times", cancelled, n)
	}
}
