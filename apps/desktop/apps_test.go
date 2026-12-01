package main

import (
	"context"
	"errors"
	"math"
	"os"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/egoist/mygo/audio"
	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/features"
	"heya/apps/desktop/internal/features/english"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
)

func (f *testAPI) Plugins(context.Context) ([]string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.plugins, f.pluginsErr
}

func (f *testAPI) Plugin(_ context.Context, method, name, path string, body []byte) ([]byte, error) {
	f.mu.Lock()
	f.pluginCalls = append(f.pluginCalls, method+" "+name+path)
	answer := f.plugin
	f.mu.Unlock()
	if answer == nil {
		return nil, &heyaapi.Error{Status: 404, Code: "not-found"}
	}
	return answer(method, name, path, body)
}

const appsCatalog = `{"version":2,"courses":[{"id":"sample","title":"示例英语","lessons":[{"pack":"sample-01","lesson":1,"title":"第1课","count":6,"position":0,"studied":0}]}],"packs":[],"current":"sample-01"}`

const appsBatch = `{"version":1,"today":{"typed":1,"seconds":90},"items":[
  {"id":"a","text":"Please check it first.","zh":"先看一下。","steps":[{"text":"check","kind":"word","zh":"检查"},{"text":"check it","kind":"phrase","zh":"看一下"}]},
  {"id":"b","text":"OK bro","zh":"好的 bro","steps":[]}]}`

// English opens in the right column  with its own native page: the
// entry card, a round read through heya, the keyboard straight into the
// slots once the column has it, ⌘→ to the next screen, Esc back.
func TestAppsEnglish(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	api := &testAPI{plugins: []string{"notes", "english"}, plugin: func(method, _, path string, _ []byte) ([]byte, error) {
		switch {
		case method == "POST":
			return []byte(`{"ok":true,"today":{"typed":2,"seconds":100,"streak":3}}`), nil
		case strings.HasPrefix(path, "/api/practice"):
			return []byte(appsBatch), nil
		case path == "/api/packs":
			return []byte(appsCatalog), nil
		case path == "/api/session":
			return []byte(`{"version":1,"session":null,"today":{"typed":1,"seconds":90,"streak":2}}`), nil
		}
		return nil, errors.New("not here")
	}}
	audio.SetVolume(0) // its key clicks stay out of the test run
	t.Cleanup(func() { audio.SetVolume(1) })
	h := newTestApp(t, api, true)
	h.waitReady(t)
	tt := h.main(t)
	tt.Frame()
	if tt.HasText("notes") {
		t.Fatal("a feature not built in is listed")
	}
	mustClick(t, tt, "English")
	tt.Frame()
	tt.Frame()
	mustLabel(t, tt, "今天 1 句 · 1 分钟 · 连续 2 天")
	mustClick(t, tt, "接着练")
	tt.Frame()
	tt.Frame()
	mustLabel(t, tt, "检查")
	mustLabel(t, tt, "第 1/2 句")
	mustLabel(t, tt, "你的答案，1 个词")
	mustLabel(t, tt, "第 1 个词，5 个字母")
	tt.Type("check") // text alone, as macOS never sends the page, types nothing
	tt.Frame()
	mustLabel(t, tt, "第 1 个词，5 个字母")
	press(tt, "chekk")
	tt.Frame()
	// The spelling only from the third failed check.
	mustLabel(t, tt, "第 1 个词，chekk，不对")
	tt.Key(ui.Super, ui.KeyRight) // ⌘→: on without it
	tt.Frame()
	mustLabel(t, tt, "看一下")
	mustLabel(t, tt, "第 1/2 句")
	mustLabel(t, tt, "你的答案，2 个词")
	mustLabel(t, tt, "第 1 个词，5 个字母")
	mustLabel(t, tt, "第 2 个词，2 个字母")
	//  removed the step tag. Check the three actual screens instead:
	// word, phrase, sentence; only then may the second sentence appear.
	tt.Key(ui.Super, ui.KeyRight)
	tt.Frame()
	mustLabel(t, tt, "先看一下。")
	mustLabel(t, tt, "第 1/2 句")
	mustLabel(t, tt, "你的答案，4 个词")
	for _, label := range []string{"第 1 个词，6 个字母", "第 2 个词，5 个字母", "第 3 个词，2 个字母", "第 4 个词，5 个字母"} {
		mustLabel(t, tt, label)
	}
	tt.Key(ui.Super, ui.KeyRight)
	tt.Frame()
	mustLabel(t, tt, "好的 bro")
	mustLabel(t, tt, "第 2/2 句")
	mustLabel(t, tt, "你的答案，2 个词")
	mustLabel(t, tt, "第 1 个词，2 个字母")
	mustLabel(t, tt, "第 2 个词，3 个字母")
	tt.Key(0, ui.KeyEscape)
	tt.Frame()
	tt.Frame()
	mustLabel(t, tt, "自由练")
	api.mu.Lock()
	calls := strings.Join(api.pluginCalls, "\n")
	api.mu.Unlock()
	for _, want := range []string{"GET english/api/session", "GET english/api/practice?pack=sample-01&from=0&limit=5", "POST english/api/session"} {
		if !strings.Contains(calls, want) {
			t.Fatalf("no %s in\n%s", want, calls)
		}
	}
	if strings.Contains(calls, "POST english/api/typing") {
		t.Fatal("a sentence not typed was noted")
	}
}

// An old heya without the route (404) shows no Apps group.
func TestAppsOldHeya(t *testing.T) {
	api := &testAPI{pluginsErr: &heyaapi.Error{Status: 404, Code: "not-found"}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	tt := h.main(t)
	tt.Frame()
	if tt.HasText("Apps") || tt.HasText("English") {
		t.Fatal("Apps shown on an old heya")
	}
}

// hiddenPage counts how often it was told it left the screen.
type hiddenPage struct{ shown, hidden int }

func (p *hiddenPage) View(*ui.Context, features.Colors) {}
func (p *hiddenPage) Shown()                            { p.shown++ }
func (p *hiddenPage) Hidden()                           { p.hidden++ }

// A page left — another page chosen, the window hidden or minimized, the
// pairing page in its place — is told so, and English stops reading.
func TestAppsHidden(t *testing.T) {
	page := &hiddenPage{}
	withFeatures(t, features.Feature{Name: "notes", Title: func() string { return "Notes" }, Detail: func() string { return "" }, Icon: kit.IconList, New: func(features.Context) features.Page { return page }})
	api := &testAPI{plugins: []string{"notes"}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	tt := h.main(t)
	h.a.selectApp("notes")
	tt.Frame()
	if page.shown != 1 || page.hidden != 0 || h.a.apps.shown != "notes" {
		t.Fatal(page, h.a.apps.shown)
	}
	h.a.selectChat()
	tt.Frame()
	if page.hidden != 1 || h.a.apps.shown != "" {
		t.Fatal(page, h.a.apps.shown)
	}
	h.a.selectApp("notes")
	tt.Frame()
	h.a.hideApp() // as the window's OnHide, OnMinimize and OnClose do
	if page.hidden != 2 {
		t.Fatal(page)
	}
}

// A restarted heya may serve new features: each time it is back online the
// list is asked again, one question at a time, and an answer from before
// it came back is dropped.
func TestAppsAskedAgainOnReconnect(t *testing.T) {
	api := &testAPI{}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	var queued []func()
	h.a.dispatch = func(fn func()) { queued = append(queued, fn) }
	runQueued := func() {
		fns := queued
		queued = nil
		for _, fn := range fns {
			fn()
		}
	}
	online := h.a.state.Snapshot()
	if !online.Connection.Online() {
		t.Fatal(online.Connection)
	}
	offline := online
	offline.Connection = appstate.Reconnecting

	h.a.askApps(online) // asks; the answer (nothing yet) is late
	stale := queued
	queued = nil
	h.a.askApps(offline)
	api.mu.Lock()
	api.plugins = []string{"english"}
	api.mu.Unlock()
	h.a.askApps(online)
	if len(queued) != 0 {
		t.Fatal("asked again while the first question was out")
	}
	api.mu.Lock()
	api.plugins = nil // what heya said before it came back
	api.mu.Unlock()
	for _, fn := range stale {
		fn()
	}
	if len(h.a.apps.names) != 0 {
		t.Fatal("an answer from before heya came back was kept", h.a.apps.names)
	}
	api.mu.Lock()
	api.plugins = []string{"english"}
	api.mu.Unlock()
	h.a.askApps(online)
	runQueued()
	if len(shownFeatures(h.a.apps.names)) != 1 {
		t.Fatal(h.a.apps.names)
	}
	runQueued()         // a page told it is connected may ask heya something of its own
	h.a.askApps(online) // still online: not asked again
	if len(queued) != 0 {
		t.Fatal("asked again while online")
	}
}

// press types text as a Mac keyboard does: key presses, no text event
// (macOS sends text only to an element taking text input).
func press(tt *ui.Tester, text string) {
	letters := []ui.Key{ui.KeyA, ui.KeyB, ui.KeyC, ui.KeyD, ui.KeyE, ui.KeyF, ui.KeyG, ui.KeyH, ui.KeyI, ui.KeyJ, ui.KeyK, ui.KeyL, ui.KeyM,
		ui.KeyN, ui.KeyO, ui.KeyP, ui.KeyQ, ui.KeyR, ui.KeyS, ui.KeyT, ui.KeyU, ui.KeyV, ui.KeyW, ui.KeyX, ui.KeyY, ui.KeyZ}
	for _, r := range text {
		switch {
		case r == ' ':
			tt.Key(0, ui.KeySpace)
		case r >= 'a' && r <= 'z':
			tt.Key(0, letters[r-'a'])
		case r >= 'A' && r <= 'Z':
			tt.Key(ui.Shift, letters[r-'A'])
		}
	}
}

// withFeatures builds Heya with these features for the test.
func withFeatures(t *testing.T, list ...features.Feature) {
	t.Helper()
	saved := featureList
	featureList = list
	t.Cleanup(func() { featureList = saved })
}

// Every slot stays aligned while typing, showing settled meanings, and
// displaying the answer card after the third failed check
//.
func TestEnglishSlotsAligned(t *testing.T) { englishAligned(t, nil) }

func englishAligned(t *testing.T, shot func(tt *ui.Tester, name string)) {
	t.Setenv("HOME", t.TempDir())
	// Keep the settled phrase on screen: the host normally runs timers inline
	// in tests, which advances past the very state whose geometry we inspect.
	hold := false
	var pending []func()
	feature := english.Feature
	feature.New = func(fc features.Context) features.Page {
		run := fc.Run
		fc.Run = func(fn func()) {
			if hold {
				pending = append(pending, fn)
			} else {
				run(fn)
			}
		}
		return english.Feature.New(fc)
	}
	withFeatures(t, feature)
	batch := `{"version":1,"today":{"typed":1,"seconds":90},"items":[
  {"id":"a","text":"It won't be enough.","zh":"会不够。","steps":[{"text":"won't be enough","kind":"phrase","zh":"会不够",
    "tokens":[{"text":"won't","ipa":"woʊnt","zh":"不会"},{"text":"be","ipa":"bi","zh":"是"},{"text":"enough","ipa":"ɪˈnʌf","zh":"足够"}]}]}]}`
	api := &testAPI{plugins: []string{"english"}, plugin: func(method, _, path string, _ []byte) ([]byte, error) {
		switch {
		case method == "POST":
			return []byte(`{"ok":true,"today":{"typed":2,"seconds":100,"streak":3}}`), nil
		case strings.HasPrefix(path, "/api/practice"):
			return []byte(batch), nil
		case path == "/api/packs":
			return []byte(appsCatalog), nil
		case path == "/api/session":
			return []byte(`{"version":1,"session":null,"today":{"typed":1,"seconds":90,"streak":2}}`), nil
		}
		return nil, errors.New("not here")
	}}
	audio.SetVolume(0)
	t.Cleanup(func() { audio.SetVolume(1) })
	h := newTestApp(t, api, true)
	h.waitReady(t)
	tt := h.main(t)
	tt.Frame()
	mustClick(t, tt, "English")
	tt.Frame()
	tt.Frame()
	mustClick(t, tt, "接着练")
	tt.Frame()
	tt.Frame()
	level := func(labels ...string) {
		t.Helper()
		var first ui.Rect
		for i, l := range labels {
			r, ok := tt.Find(l)
			if !ok {
				t.Fatalf("no %q in %q", l, tt.Texts())
			}
			if i == 0 {
				first = r
			} else if r.Y != first.Y || math.Abs(float64(r.H-first.H)) > 1 { // the slot being typed: its line 1 point thicker, down
				t.Fatalf("%q at %v, %q at %v", labels[0], first, l, r)
			}
		}
	}
	if tt.HasText("不会") {
		t.Fatal("meaning visible before the phrase is correct")
	}
	mustLabel(t, tt, "会不够") // the prompt stays visible while the answer is hidden
	level("第 1 个词，4 个字母", "第 2 个词，2 个字母", "第 3 个词，6 个字母")
	if shot != nil {
		shot(tt, "phrase")
	}
	hold = true
	press(tt, "wontbeenough")
	tt.Frame()
	mustLabel(t, tt, "/woʊnt/") // the phonetics appear once the phrase is correct
	for _, meaning := range []string{"不会", "是", "足够"} {
		// A whole text, not inside one: the one-time card on how a sentence is cut says 「就是一步」.
		if slices.Contains(tt.Texts(), meaning) {
			t.Fatalf("meaning %q under a slot: the line was taken out ", meaning)
		}
	}
	level("第 1 个词，won't", "第 2 个词，be", "第 3 个词，enough")
	tt.Key(ui.Super, ui.KeyRight) // on to the sentence
	hold = false
	for _, fn := range pending {
		fn() // the old turn's timer cannot advance this new screen
	}
	tt.Frame()
	press(tt, "izwontbeenough") // all full, checked: only the first wrong
	tt.Frame()
	for range 2 {
		press(tt, "iz")
		tt.Frame()
	}
	mustLabel(t, tt, "It won't be enough.") // third wrong opens the complete answer card
	level("第 1 个词，iz，不对，答案是 It", "第 2 个词，4 个字母", "第 3 个词，2 个字母", "第 4 个词，6 个字母")
	if shot != nil {
		shot(tt, "wrong")
	}
}

// 这句怎么记: the card stays on every screen;
// only completed blocks reveal their English and notes, independently of the
// answer toggle. Going back hides blocks beyond that screen. Made-up sentence.
func TestEnglishMemoryCard(t *testing.T) { englishMemory(t, nil) }

func englishMemory(t *testing.T, shot func(tt *ui.Tester, name string)) {
	t.Setenv("HOME", t.TempDir())
	batch := `{"version":1,"today":{"typed":1,"seconds":90},"items":[
  {"id":"x","text":"I fixed the bug on the server. You can test it now.","zh":"我在服务器上修好了 bug，你现在可以测了。",
   "steps":[{"text":"fixed","kind":"word","zh":"修好"},{"text":"I fixed the bug","kind":"phrase","zh":"我修好了 bug"},
     {"text":"on the server","kind":"phrase","zh":"在服务器上"},{"text":"can test it","kind":"phrase","zh":"可以测了"}],
   "memory":{"blocks":["I fixed the bug","on the server.","You can test it now."],
     "zh":[{"text":"我","block":0},{"text":"在服务器上","block":1},{"text":"修好了 bug","block":0},{"text":"，","block":-1},
       {"text":"你现在可以测了","block":2},{"text":"。","block":-1}],
     "notes":[{"block":0,"text":"中文只说「修好了」，英文要补上 the bug。"},{"block":1,"text":"「在服务器上」在动词前，英文放句尾。"},
       {"block":2,"text":"「可以」英文是 can，放在 test 前面。"}]}}]}`
	api := &testAPI{plugins: []string{"english"}, plugin: func(method, _, path string, _ []byte) ([]byte, error) {
		switch {
		case method == "POST":
			return []byte(`{"ok":true,"today":{"typed":2,"seconds":100,"streak":3}}`), nil
		case strings.HasPrefix(path, "/api/practice"):
			return []byte(batch), nil
		case path == "/api/packs":
			return []byte(appsCatalog), nil
		case path == "/api/session":
			return []byte(`{"version":1,"session":null,"today":{"typed":1,"seconds":90,"streak":2}}`), nil
		}
		return nil, errors.New("not here")
	}}
	audio.SetVolume(0)
	t.Cleanup(func() { audio.SetVolume(1) })
	h := newTestApp(t, api, true)
	h.waitReady(t)
	tt := h.main(t)
	tt.Frame()
	mustClick(t, tt, "English")
	tt.Frame()
	tt.Frame()
	mustClick(t, tt, "接着练")
	tt.Frame()
	tt.Frame()
	blocks := []string{"I fixed the bug", "on the server.", "You can test it now."}
	notes := []string{"中文只说「修好了」，英文要补上 the bug。", "「在服务器上」在动词前，英文放句尾。", "「可以」英文是 can，放在 test 前面。"}
	memory := func(typed [3]bool) {
		t.Helper()
		mustLabel(t, tt, "这句怎么记")
		mustLabel(t, tt, "中文：「我」第 1 块，「在服务器上」第 2 块，「修好了 bug」第 1 块，「你现在可以测了」第 3 块")
		for i := range blocks {
			for _, text := range []string{blocks[i], notes[i]} {
				if visible := hasLabel(tt, text); visible != typed[i] {
					t.Errorf("block %d visibility = %v, want %v: %q", i+1, visible, typed[i], text)
				}
			}
		}
	}
	memory([3]bool{}) // first word screen: Chinese only
	for i, words := range []string{"fixed", "ifixedthebug", "ontheserver"} {
		press(tt, words)
		tt.Frame()
		memory([3]bool{i >= 1, i >= 2, false})
	}
	press(tt, "ca")
	tt.Frame()
	memory([3]bool{true, true, false})
	if shot != nil {
		shot(tt, "half")
	}
	tt.Key(ui.Super, ui.KeySemicolon) // revealing a phrase must not reveal an untyped block
	tt.Frame()
	mustLabel(t, tt, "can test it")
	memory([3]bool{true, true, false})
	tt.Key(ui.Super, ui.KeySemicolon)
	tt.Frame()
	memory([3]bool{true, true, false})
	if shot != nil {
		shot(tt, "hidden")
	}
	tt.Key(ui.Super, ui.KeyRight)
	tt.Frame()
	memory([3]bool{true, true, false}) // the skipped third block stays hidden on the sentence screen
	press(tt, "ifixedthebugontheserver")
	tt.Frame()
	memory([3]bool{true, true, false})
	tt.Key(ui.Super, ui.KeySemicolon)
	tt.Frame()
	mustLabel(t, tt, "I fixed the bug on the server. You can test it now.")
	memory([3]bool{true, true, false})
	tt.Key(ui.Super, ui.KeySemicolon)
	press(tt, "youcantestitnow")
	tt.Frame()
	completeMemory := func() {
		t.Helper()
		memory([3]bool{true, true, true})
		for _, text := range []string{"这句怎么记", "3 块 · 都打过了",
			"中文：「我」第 1 块，「在服务器上」第 2 块，「修好了 bug」第 1 块，「你现在可以测了」第 3 块",
			"第 1 块，I fixed the bug", "第 2 块，on the server.", "第 3 块，You can test it now.",
			"中文只说「修好了」，英文要补上 the bug。", "「在服务器上」在动词前，英文放句尾。", "「可以」英文是 can，放在 test 前面。"} {
			mustLabel(t, tt, text)
		}
	}
	completeMemory()
	tt.Key(ui.Super, ui.KeySemicolon) // settled memory no longer follows the answer toggle
	tt.Frame()
	completeMemory()
	if shot != nil {
		shot(tt, "sentence")
	}
	tt.Key(ui.Super, ui.KeyLeft)
	tt.Frame()
	memory([3]bool{true, true, false}) // back keeps the card, hiding the skipped block again
	api.mu.Lock()
	calls := strings.Join(api.pluginCalls, "\n")
	api.mu.Unlock()
	if !strings.Contains(calls, "POST english/api/lesson") {
		t.Fatal(calls)
	}
}

// Course catalog: default current, then select a lesson made by the user.
func TestEnglishPackSource(t *testing.T) {
	t.Setenv("HOME", t.TempDir()) // the choice is kept in ~/.config/heya/english.json: not the real one
	var mu sync.Mutex
	var asked []string
	api := &testAPI{plugins: []string{"english"}, plugin: func(method, _, path string, _ []byte) ([]byte, error) {
		mu.Lock()
		asked = append(asked, method+" "+path)
		mu.Unlock()
		switch {
		case method == "POST":
			return []byte(`{"ok":true,"today":{"typed":2,"seconds":100,"streak":3}}`), nil
		case path == "/api/packs":
			return []byte(`{"version":2,"courses":[{"id":"sample","title":"示例英语","lessons":[{"pack":"sample-01","lesson":1,"count":6,"position":2,"studied":1}]}],"packs":[{"id":"standup-basics","title":"站会汇报","topic":"站会","count":6,"typed":0,"position":3,"studied":2}],"current":"sample-01"}`), nil
		case strings.HasPrefix(path, "/api/practice"):
			return []byte(`{"version":1,"items":[{"id":"pk:standup-basics:1","text":"I fixed the login bug yesterday.","zh":"我昨天把登录的 bug 修好了。","steps":[]}]}`), nil
		case path == "/api/session":
			return []byte(`{"version":1,"session":null,"today":{"typed":1,"seconds":90,"streak":2}}`), nil
		}
		return nil, errors.New("not here")
	}}
	audio.SetVolume(0)
	t.Cleanup(func() { audio.SetVolume(1) })
	h := newTestApp(t, api, true)
	h.waitReady(t)
	tt := h.main(t)
	tt.Frame()
	mustClick(t, tt, "English")
	tt.Frame()
	tt.Frame()
	mustLabel(t, tt, "课程")
	mustLabel(t, tt, "第1课 · 33% · 已学1次")
	mustClick(t, tt, "示例英语")
	tt.Frame()
	mustClick(t, tt, "自己做的")
	tt.Frame()
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		saveShot(t, tt, dir+"/english-pack-source.png")
	}
	mustClick(t, tt, "接着练")
	tt.Frame()
	tt.Frame()
	mu.Lock()
	defer mu.Unlock()
	if !slices.Contains(asked, "GET /api/practice?pack=standup-basics&from=3&limit=5") {
		t.Fatal(asked)
	}
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		saveShot(t, tt, dir+"/english-pack-round.png")
	}
}
