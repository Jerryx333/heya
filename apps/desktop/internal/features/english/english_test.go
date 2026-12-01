package english

import (
	"context"
	"encoding/json"
	"fmt"
	"github.com/egoist/mygo/ui"
	"os"
	"reflect"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"heya/apps/desktop/internal/features"
	"heya/apps/desktop/internal/heyaapi"
)

const testCatalog = `{"version":2,"courses":[],"packs":[{"id":"test","title":"Test","count":3,"position":0,"studied":0}],"current":"test"}`

const batch = `{"version":1,"lang":"en","left":2,"today":{"date":"2026-11-04","typed":1,"seconds":90},"items":[
  {"id":"a","text":"Please check it first.","zh":"先看一下。","original":"pls check first","word":"check","wordZh":"检查",
   "steps":[{"text":"check","kind":"word","zh":"检查"},{"text":"check it","kind":"phrase","zh":"看一下"},{"text":"...","kind":"word","zh":"空"}],
   "future":true},
  {"id":"b","text":"OK bro","zh":"好的 bro","word":"bro","wordZh":"兄弟","steps":[],
   "tokens":[{"text":"OK","ipa":"oʊˈkeɪ"},{"text":"bro","ipa":"broʊ"}]},
  {"id":"c","text":"When you get there, call me first.","zh":"到了先给我打电话。","steps":[],
   "halves":[{"text":"When you get there,","zh":"前半句"},{"text":"call me first.","zh":"后半句"}]}]}`

// fake is sample-language-plugin's service as the page reaches it through heya; Run and
// Update run at once, as if the call came back before the next frame.
type fake struct {
	mu     sync.Mutex
	answer func(method, path string, body []byte) ([]byte, error)
	calls  []string
	bodies [][]byte
}

func (f *fake) context() features.Context {
	call := func(method, path string, body []byte) ([]byte, error) {
		f.mu.Lock()
		f.calls = append(f.calls, method+" "+path)
		if body != nil {
			f.bodies = append(f.bodies, body)
		}
		answer := f.answer // under the lock: a test may swap it while the voice preloads
		f.mu.Unlock()
		return answer(method, path, body)
	}
	return features.Context{
		Get:    func(_ context.Context, path string) ([]byte, error) { return call("GET", path, nil) },
		Post:   func(_ context.Context, path string, body []byte) ([]byte, error) { return call("POST", path, body) },
		Run:    func(fn func()) { fn() },
		Update: func(fn func()) { fn() },
	}
}

func serve(posted string) *fake {
	return &fake{answer: func(method, path string, _ []byte) ([]byte, error) {
		if path == "/api/packs" {
			return []byte(testCatalog), nil
		}
		if method == "POST" {
			return []byte(posted), nil
		}
		return []byte(batch), nil
	}}
}

// typeText is what the keyboard sends: letters, and a space between words.
func typeText(m *Model, text string) {
	for _, r := range text {
		if r == ' ' {
			m.Space()
		} else {
			m.Type(r)
		}
	}
}

// One slot per word, checked as example.invalid does: a full word just
// moves on, the whole screen is checked at the end; case and punctuation don't
// count.
// Every mechanical pack is in the App and reads in: a short clip for each
// letter and for delete, return and space, a letter its own.
func TestKeyPacks(t *testing.T) {
	choices := KeyPacks()
	var tickIndex = -1
	for i, p := range choices {
		if p.ID == "tick" {
			if tickIndex != -1 {
				t.Fatal("duplicate tick")
			}
			tickIndex = i
		}
	}
	if tickIndex < 1 || choices[tickIndex-1].ID != "bubble" || !synth("tick") {
		t.Fatal("tick must be a synth immediately after bubble")
	}
	if choices[tickIndex].Name != "轻点" || zh.SoundTick != "轻点" || en.SoundTick != "Tick" {
		t.Fatal("tick translations")
	}
	if DefaultSettings().KeySound != "tick" {
		t.Fatal("default key sound changed")
	}
	settings := DefaultSettings()
	settings.KeySound = "tick"
	path := t.TempDir() + "/english.json"
	settings.Save(path)
	if LoadSettings(path).KeySound != "tick" {
		t.Fatal("tick did not survive settings reload")
	}
	n := 0
	for _, p := range KeyPacks() {
		if synth(p.ID) {
			continue
		}
		n++
		pack, err := readPack(p.ID)
		if err != nil {
			t.Fatalf("bundled recording %s: %v", p.ID, err)
		}
		for _, key := range []string{"a", "z", "back", "enter", "space"} {
			if _, ok := pack.keys[key]; !ok {
				t.Errorf("%s is missing key %s", p.ID, key)
			}
		}
	}
	if n != 8 {
		t.Fatal(n)
	}
	if _, err := readPack("gone"); err == nil {
		t.Fatal("a pack not here read in")
	}
	var s sounds
	if s.Load("click") != nil || s.Load("eg-oreo") != nil {
		t.Fatal("load")
	}
	if s.Load("tick") != nil || s.tick == nil || s.tick.Duration() != 30*time.Millisecond {
		t.Fatal("tick must use its generated 30 ms buffer")
	}
	englishLocale(t)
	if KeyPacks()[tickIndex].Name != "Tick" {
		t.Fatal("tick did not relabel")
	}
}

func TestSlots(t *testing.T) {
	if got := Words("Don't re-cut it, OK?"); !reflect.DeepEqual(got, []string{"don't", "recut", "it", "ok"}) {
		t.Fatal(got)
	}
	if got := Shown("Don't re-cut it, OK?"); !reflect.DeepEqual(got, []string{"Don't", "re-cut", "it", "OK"}) {
		t.Fatal(got)
	}
	s := NewSlots("Don't re-cut it, OK?")
	typ := func(text string) {
		for _, r := range text {
			s.Type(r)
		}
	}
	wrong := func(want ...int) {
		t.Helper()
		got := []int{}
		for i := range s.Answer {
			if s.Wrong[i] {
				got = append(got, i)
			}
		}
		if !reflect.DeepEqual(got, append([]int{}, want...)) {
			t.Fatalf("wrong %v, want %v", got, want)
		}
	}
	at := func(want int) {
		t.Helper()
		if s.Active != want {
			t.Fatalf("active %d, want %d", s.Active, want)
		}
	}
	typ("DON'T")
	if s.Inputs[0] != "don't" {
		t.Fatal(s.Inputs)
	}
	at(1)
	typ("recat")
	wrong() // not checked yet
	at(2)
	s.Space() // the space after a word that went on by itself is its end, not a skip
	at(2)
	s.Space() // another skips a word, unchecked
	at(3)
	typ("ok")
	at(2) // the word skipped is still to type
	typ("is")
	wrong(1, 2) // nothing left to type: checked
	if s.Fails != 1 || s.ShowsAnswer() {
		t.Fatal(s.Fails)
	}
	at(1)       // the cursor on the first wrong
	s.Type('r') // a key on a wrong word empties it, then goes in
	if s.Inputs[1] != "r" {
		t.Fatal(s.Inputs)
	}
	wrong(2)
	typ("ecut")
	at(2)
	s.Delete() // delete takes a letter and the mark
	if s.Inputs[2] != "i" {
		t.Fatal(s.Inputs)
	}
	wrong()
	s.Delete()
	s.Delete() // on an empty slot, back a word
	at(1)
	s.Select(2)
	s.Type('x')
	s.Submit() // return checks as it stands
	wrong(2)
	s.Submit()
	if !s.ShowsAnswer() {
		t.Fatal(s.Fails)
	}
	typ("it")
	if !s.Done() {
		t.Fatal(s.Inputs)
	}
	s.Type('z')
	if !reflect.DeepEqual(s.Inputs, []string{"don't", "recut", "it", "ok"}) {
		t.Fatal(s.Inputs)
	}
	last := NewSlots("go now")
	for _, r := range "gon" {
		last.Type(r)
	}
	last.Space() // space on the last word checks
	if !last.Wrong[1] || len(last.Wrong) != 1 {
		t.Fatal(last.Wrong)
	}
}

// quiet is a model for tests: no sounds, no reading, no waiting between screens.
func quiet(f *fake, now func() time.Time) *Model {
	m := NewModel(f.context(), now)
	m.Settings.AutoRead = false
	m.Settle, m.After = 0, 0
	m.Sound.mute.Store(true)
	m.Sound.quiet.Store(true)
	m.Throws.present = func(c *ui.Context) bool { return c.WindowActive() && !c.WindowHidden() }
	m.Voice.play = func(context.Context, string) error { return nil }
	return m
}

func posted(f *fake, path string) [][]byte {
	f.mu.Lock()
	defer f.mu.Unlock()
	var out [][]byte
	n := 0
	for _, call := range f.calls {
		if strings.HasPrefix(call, "POST ") {
			if call == "POST "+path {
				out = append(out, f.bodies[n])
			}
			n++
		}
	}
	return out
}

// Each slot's IPA, a long sentence's halves, and what each level types.
func TestRoundOfQuestions(t *testing.T) {
	b, err := decodeBatch([]byte(batch))
	if err != nil {
		t.Fatal(err)
	}
	qs := Round(b.Items, ModeWord)
	var steps []string
	for _, q := range qs {
		steps = append(steps, fmt.Sprint(q.Step.Kind, q.Position, "/", q.Count, "h", q.Half))
	}
	if want := []string{"word1/3h0", "phrase2/3h0", "sentence3/3h0", "sentence1/1h0", "sentence1/2h1", "sentence2/2h2"}; !reflect.DeepEqual(steps, want) {
		t.Fatal(steps)
	}
	if tok, ok := qs[3].Token(1); !ok || tok.IPA != "broʊ" {
		t.Fatal(tok, ok)
	}
	if !reflect.DeepEqual(qs[3].Shown(), []string{"OK", "bro"}) || qs[4].Step.Zh != "前半句" || !qs[5].Last() || qs[4].Last() {
		t.Fatal(qs[3].Shown(), qs[4], qs[5])
	}
	if got := len(Round(b.Items, ModeSentence)); got != 4 {
		t.Fatal(got)
	}
	if got := Round(b.Items[:1], ModeMixed); len(got) != 2 || got[0].Step.Kind != "phrase" {
		t.Fatal(got)
	}
}

// A round: a right screen turns green and the next comes by itself; a wrong
// word breaks the streak; the sentence is noted when its last screen is
// right; the finished card has the numbers and the round's end goes to the Mac.
func TestRound(t *testing.T) {
	f := &fake{answer: func(method, path string, _ []byte) ([]byte, error) {
		if path == "/api/packs" {
			return []byte(testCatalog), nil
		}
		if method == "POST" {
			return []byte(`{"ok":true,"today":{"typed":2,"seconds":102,"streak":4}}`), nil
		}
		return []byte(batch), nil
	}}
	clock := time.Unix(1000, 0)
	m := quiet(f, func() time.Time { return clock })
	m.Start(ModeWord)
	if m.Phase != Typing || m.Question().Step.Zh != "检查" || m.HintShown {
		t.Fatal(m.Phase, m.Question())
	}
	typeText(m, "chekk")
	if m.Wrongs != 1 || m.Combo != 0 {
		t.Fatal(m.Wrongs, m.Combo)
	}
	typeText(m, "check")
	if m.Index != 1 || m.Combo != 1 {
		t.Fatal(m.Index, m.Combo)
	}
	typeText(m, "check it")
	clock = clock.Add(12 * time.Second)
	typeText(m, "please check it first")
	// These sentences have no memory cards, so their timer advances them too.
	if m.Index != 3 || m.SentenceNumber() != 2 || m.Combo != 3 {
		t.Fatal(m.Index, m.SentenceNumber(), m.Combo)
	}
	if got := posted(f, "/api/typing"); len(got) != 1 || !strings.Contains(string(got[0]), `"id":"a","seconds":12`) || !strings.Contains(string(got[0]), `"completionID":`) { // the word it had wrong
		t.Fatal(got)
	}
	if m.Today.Streak != 4 {
		t.Fatal(m.Today)
	}
	m.Skip() // not typed: the streak goes, nothing noted
	if m.Combo != 0 || m.Index != 4 {
		t.Fatal(m.Combo, m.Index)
	}
	typeText(m, "when you get there")
	if m.Index != 5 || m.Combo != 1 {
		t.Fatal(m.Index, m.Combo)
	}
	typeText(m, "call me first")
	if m.Phase != Done {
		t.Fatal(m.Phase)
	}
	r := m.Result
	if r.Screens != 6 || r.FirstTry != 4 || r.Accuracy != 67 || r.Sentences != 3 || r.Streak != 4 || r.QuoteZh != "到了先给我打电话。" {
		t.Fatalf("%+v", r)
	}
	if got := posted(f, "/api/session"); len(got) == 0 || string(got[len(got)-1]) != `{"done":true}` {
		t.Fatal(got)
	}
	if m.Session != nil {
		t.Fatal(m.Session)
	}
}

// Where a round stands is kept on the Mac, shared with the iPhone; the entry
// card carries on from it, and ✕ keeps the place.
func TestResume(t *testing.T) {
	f := &fake{answer: func(method, path string, _ []byte) ([]byte, error) {
		switch {
		case method == "POST":
			return []byte(`{"ok":true}`), nil
		case path == "/api/session":
			return []byte(`{"version":1,"session":{"mode":"sentence","ids":["c","a"],"index":1},"today":{"typed":3,"seconds":60,"streak":2}}`), nil
		case path == "/api/packs":
			return []byte(testCatalog), nil
		case path == "/api/practice?pack=test&from=0&limit=5":
			return []byte(batch), nil
		}
		return nil, &heyaapi.Error{Status: 404, Code: "not-found"}
	}}
	m := quiet(f, nil)
	m.LoadEntry()
	if m.Session == nil || m.Session.Mode != ModeSentence || m.Today.Streak != 2 {
		t.Fatal(m.Session, m.Today)
	}
	m.Mode = ModeSentence
	m.Resume()
	if m.Phase != Typing || m.Index != 0 || m.Mode != ModeSentence {
		t.Fatal(m.Phase, m.Index, m.Mode)
	}
	m.Close()
	if m.Phase != Entry {
		t.Fatal(m.Phase)
	}
	// ✕ keeps the place and says 不在练了; done would clear the place.
	got := posted(f, "/api/session")
	var last struct {
		Session
		Idle bool `json:"idle"`
	}
	if len(got) == 0 || json.Unmarshal(got[len(got)-1], &last) != nil || last.Mode != ModeSentence || last.Index != 0 || !last.Idle {
		t.Fatal(got)
	}
	for _, b := range got {
		if string(b) == `{"done":true}` {
			t.Fatal(got)
		}
	}
	// Carried on from the second screen: the done card counts only what was typed this time.
	m.Resume()
	total := len(m.Questions)
	for m.Phase == Typing {
		typeText(m, strings.Join(Words(m.Question().Step.Text), " "))
		m.advance() // the fake runs no timers: the green goes on by hand
	}
	if m.Result == nil || m.Result.Screens != total || m.Result.Accuracy != 100 {
		t.Fatal(m.Result, total)
	}
}

// Typing tells the service 正在练 at most once a minute.
func TestTypingPings(t *testing.T) {
	f := &fake{answer: func(method, path string, _ []byte) ([]byte, error) {
		switch {
		case method == "POST":
			return []byte(`{"ok":true,"today":{"typed":1,"seconds":9,"streak":1}}`), nil
		case path == "/api/packs":
			return []byte(testCatalog), nil
		case path == "/api/practice?pack=test&from=0&limit=5":
			return []byte(`{"version":1,"items":[{"id":"t","text":"Call me first.","zh":"先给我打电话。","steps":[{"text":"call","kind":"word","zh":"打电话"}]}]}`), nil
		}
		return []byte(`{"version":1,"session":null}`), nil
	}}
	at := time.Date(2026, 11, 6, 9, 0, 0, 0, time.Local)
	m := quiet(f, func() time.Time { return at })
	m.LoadEntry()
	m.Start(ModeWord)
	pings := func() int {
		f.mu.Lock()
		defer f.mu.Unlock()
		n := 0
		for _, c := range f.calls {
			if c == "GET /api/practice?limit=1&pack=test" {
				n++
			}
		}
		return n
	}
	typeText(m, "ca")
	if pings() != 1 {
		t.Fatal(f.calls)
	}
	at = at.Add(59 * time.Second)
	typeText(m, "l")
	if pings() != 1 {
		t.Fatal(f.calls)
	}
	at = at.Add(2 * time.Second)
	typeText(m, "l")
	if pings() != 2 {
		t.Fatal(f.calls)
	}
	// A new round's first key says it at once, though a minute has not gone by.
	m.Close()
	m.Start(ModeWord)
	typeText(m, "c")
	if pings() != 3 {
		t.Fatal(f.calls)
	}
}

// Answers are hidden initially; manual visibility persists while typing.
func TestHintAndSettings(t *testing.T) {
	m := quiet(serve(`{}`), nil)
	m.Start(ModeSentence)
	if m.HintShown {
		t.Fatal("answer shown by default")
	}
	m.ToggleHint()
	m.Combo = 3
	typeText(m, "p")
	if !m.HintShown || m.Combo != 3 {
		t.Fatal("typing changed answer visibility or combo")
	}
	m.ToggleHint()
	if m.HintShown {
		t.Fatal("answer did not hide")
	}
	file := t.TempDir() + "/english.json"
	s := DefaultSettings()
	s.KeySound, s.ErrorSound, s.Rate = "cherrymx-blue-abs", "buzzer", "0.5"
	s.Save(file)
	if got := LoadSettings(file); got != s {
		t.Fatal(got)
	}
	// The switches before: off stays off, on takes the default; a pack
	// not known takes the default.
	for raw, want := range map[string][2]string{
		`{}`:                                    {"tick", "duang"},
		`{"keySound":""}`:                       {"tick", "duang"},
		`{"keySound":"eg-oreo"}`:                {"tick", "duang"},
		`{"keySound":"cherrymx-blue-abs"}`:      {"cherrymx-blue-abs", "duang"},
		`{"keySound":false,"errorSound":false}`: {"off", "off"},
		`{"keySound":true,"errorSound":true}`:   {"tick", "duang"},
		`{"hint":"always","keySound":"gone"}`:   {"tick", "duang"},
	} {
		if err := os.WriteFile(file, []byte(raw), 0o600); err != nil {
			t.Fatal(err)
		}
		if got := LoadSettings(file); [2]string{got.KeySound, got.ErrorSound} != want {
			t.Fatal(raw, got.KeySound, got.ErrorSound)
		}
	}
	if got := LoadSettings(t.TempDir() + "/none.json"); got != DefaultSettings() {
		t.Fatal(got)
	}
	var labels []string
	for _, n := range []int{1, 5, 10, 20, 35} {
		l, _, _ := ComboLevel(n)
		labels = append(labels, l)
	}
	if !reflect.DeepEqual(labels, []string{"GREAT", "AMAZING", "UNSTOPPABLE", "PERFECT", "LEGENDARY"}) || ComboNote(7) != 1 {
		t.Fatal(labels)
	}
	if audioPath("Don't go, OK?", "0.75") != "/api/audio?text=Don%27t+go%2C+OK%3F&rate=0.75" {
		t.Fatal(audioPath("Don't go, OK?", "0.75"))
	}
}

// The voice fetches the audio through heya once, plays it, and a reading
// stopped before its audio came never starts.
func TestVoice(t *testing.T) {
	gets := 0
	v := newVoice(func(context.Context, string) ([]byte, error) { gets++; return []byte("m4a"), nil })
	var played []string
	v.play = func(_ context.Context, file string) error { played = append(played, file); return nil }
	if !v.Say("Hi there", "1", 2) || len(played) != 2 || gets != 1 {
		t.Fatal(played, gets)
	}
	v.Say("Hi there", "1", 1)
	if gets != 1 {
		t.Fatal("fetched again")
	}
	failing := newVoice(func(context.Context, string) ([]byte, error) {
		return nil, &heyaapi.Error{Status: 502, Code: "plugin-down"}
	})
	if failing.Say("Hi", "1", 1) || !failing.Failed() || failing.Reading() {
		t.Fatal("a failed fetch reads")
	}
}

// A service that is down, a newer format, nothing to type, and a note that
// fails say so; the practice goes on.
func TestFailures(t *testing.T) {
	down := &fake{answer: func(string, string, []byte) ([]byte, error) {
		return nil, &heyaapi.Error{Status: 502, Code: "plugin-down"}
	}}
	m := quiet(down, nil)
	m.Start(ModeWord)
	if m.Phase != Failed || describe(m.Failure) != "Mac 上的服务没在运行。" {
		t.Fatal(m.Phase, describe(m.Failure))
	}
	for text, phase := range map[string]Phase{
		`{"version":2,"items":[]}`:                                  Outdated,
		`{"version":1,"items":[{"id":"x","text":"...","zh":"省略"}]}`: Empty,
		`not json`: Failed,
	} {
		m := quiet(&fake{answer: func(method, path string, body []byte) ([]byte, error) {
			if path == "/api/packs" {
				return []byte(testCatalog), nil
			}
			return []byte(text), nil
		}}, nil)
		m.Start(ModeWord)
		if m.Phase != phase {
			t.Fatal(text, m.Phase)
		}
	}
	f := &fake{answer: func(method, path string, _ []byte) ([]byte, error) {
		if path == "/api/packs" {
			return []byte(testCatalog), nil
		}
		if method == "POST" {
			return nil, &heyaapi.TransportError{Err: context.DeadlineExceeded}
		}
		return []byte(batch), nil
	}}
	m = quiet(f, nil)
	m.Start(ModeSentence)
	typeText(m, "please check it first")
	if m.Phase != Typing || m.saveError() != "没保存到 Mac：连不上 Mac。" {
		t.Fatal(m.Phase, m.saveError())
	}
}

// The shake and streak bump only play for changes on the screen in view.
func TestCalmEntry(t *testing.T) {
	m := NewModel(features.Context{}, time.Now)
	m.Sound.mute.Store(true)
	m.Wrongs, m.Combo, m.turn = 4, 3, 7
	p := &page{m: m, seenTurn: -1}
	p.watch()
	if p.shake || p.bump {
		t.Fatal("played coming in", p.shake, p.bump)
	}
	m.Wrongs++
	p.watch()
	if !p.shake || p.bump {
		t.Fatal("a wrong check on the screen", p.shake, p.bump)
	}
	m.turn++
	p.watch()
	if p.shake {
		t.Fatal("a new screen shakes")
	}
	m.Combo++
	p.watch()
	if !p.bump {
		t.Fatal("the streak up, no bump")
	}
	p.Hidden()
	m.turn, m.Combo, m.Wrongs = 9, 6, 8 // a round resumed, coming back
	p.watch()
	if p.shake || p.bump {
		t.Fatal("played coming back", p.shake, p.bump)
	}
}

// 这句怎么记: a block's English shows once typed on an
// earlier screen of its sentence, the screen's own block is the one being
// typed, and the sentence's screen has them all. The sentence is made up.
func TestMemory(t *testing.T) {
	item := Item{ID: "x", Text: "I fixed the bug on the server. You can test it now.", Zh: "我在服务器上修好了 bug，你现在可以测了。",
		Steps: []Step{{Text: "fixed", Kind: "word"}, {Text: "I fixed the bug", Kind: "phrase"}, {Text: "on the server", Kind: "phrase"},
			{Text: "can test it", Kind: "phrase"}},
		Memory: &Memory{Blocks: []string{"I fixed the bug", "on the server.", "You can test it now."},
			Zh:    []MemoryZh{{"我", 0}, {"在服务器上", 1}, {"修好了 bug", 0}, {"，", -1}, {"你现在可以测了", 2}, {"。", -1}},
			Notes: []MemoryNote{{0, "中文只说「修好了」，英文要补上 the bug。"}, {1, "「在服务器上」在动词前，英文放句尾。"}}}}
	m := NewModel(features.Context{}, time.Now)
	m.Sound.mute.Store(true)
	m.Questions, m.Phase = Round([]Item{item}, ModeWord), Typing
	want := [][2]string{{"", "0"}, {"", "0"}, {"0", "1"}, {"01", "2"}, {"01", "2"}}
	if len(m.Questions) != len(want) {
		t.Fatal(len(m.Questions))
	}
	for i, w := range want {
		m.Index = i
		for k := range i {
			m.done[k] = true // the screens before typed right
		}
		st, ok := m.Memory()
		if !ok {
			t.Fatal(i, "no card")
		}
		var typed, typing string
		for b := range st.Typed {
			if st.Typed[b] {
				typed += fmt.Sprint(b)
			}
			if st.Typing[b] {
				typing += fmt.Sprint(b)
			}
		}
		if [2]string{typed, typing} != w {
			t.Fatal(i, typed, typing)
		}
	}
	if got := item.Memory.BlockZh(0); got != "我…修好了 bug" {
		t.Fatal(got)
	}
	// A screen skipped isn't typed: 「on the server」 skipped, its block stays dashed.
	m.Index, m.done = 3, map[int]bool{0: true, 1: true}
	if st, _ := m.Memory(); st.Typed[1] {
		t.Fatal("a skipped screen counted as typed")
	}
	if !item.Memory.Valid(item.Text, item.Zh) || item.Memory.Valid(item.Text+" Again.", item.Zh) || item.Memory.Valid(item.Text, "改过的中文。") {
		t.Fatal("valid only for its own sentence")
	}
	item.Memory.Notes[0].Block = 7
	if item.Memory.Valid(item.Text, item.Zh) {
		t.Fatal("a note on no block")
	}
	// A word in two blocks is only the one's it stands in.
	owl := Item{ID: "o", Text: "The owl follows the fox.", Zh: "猫头鹰跟着狐狸。",
		Steps: []Step{{Text: "the", Kind: "word"}, {Text: "the fox", Kind: "phrase"}},
		Memory: &Memory{Blocks: []string{"The owl follows", "the fox."},
			Zh: []MemoryZh{{"猫头鹰跟着", 0}, {"狐狸", 1}, {"。", -1}}, Notes: []MemoryNote{{1, "这是一条编的记法"}}}}
	m.Questions, m.Index, m.done = Round([]Item{owl}, ModeWord), 0, map[int]bool{}
	if st, _ := m.Memory(); !st.Typing[0] || st.Typing[1] {
		t.Fatal("the: one block being typed", st.Typing)
	}
	move := Item{ID: "w", Text: "We move it when it moves.", Zh: "我们挪它，它动的时候。",
		Steps: []Step{{Text: "when", Kind: "word"}, {Text: "it", Kind: "word"}, {Text: "moves", Kind: "word"}, {Text: "move it", Kind: "phrase"}},
		Memory: &Memory{Blocks: []string{"We move it", "when it moves."},
			Zh: []MemoryZh{{"我们挪它", 0}, {"，", -1}, {"它动的时候", 1}, {"。", -1}}, Notes: []MemoryNote{{1, "这是一条编的记法"}}}}
	m.Questions, m.Index, m.done = Round([]Item{move}, ModeWord), 3, map[int]bool{0: true, 1: true, 2: true}
	if st, _ := m.Memory(); st.Typed[1] || st.Typed[0] {
		t.Fatal("when, it, moves: the second block's own it never typed", st.Typed)
	}
	m.Questions = Round([]Item{{ID: "y", Text: "Use this.", Steps: []Step{{Text: "use", Kind: "word"}}}}, ModeWord)
	m.Index = 0
	if _, ok := m.Memory(); ok {
		t.Fatal("a card for a sentence without one")
	}
}

// Course packs imported on the Mac: listed on the entry card, a round
// of 自由练 drawn from the chosen one; a pack gone from the Mac goes back to
// the lesson.
func TestPackSource(t *testing.T) {
	f := &fake{answer: func(method, path string, _ []byte) ([]byte, error) {
		switch {
		case path == "/api/packs":
			return []byte(`{"version":1,"packs":[{"id":"demo-pack","title":"样例","topic":"t","count":6,"typed":0}]}`), nil
		case path == "/api/session":
			return []byte(`{"version":1,"session":null}`), nil
		}
		return []byte(batch), nil
	}}
	m := quiet(f, nil)
	m.LoadEntry()
	if len(m.Packs) != 1 || m.Packs[0].Title != "样例" || m.Packs[0].Count != 6 {
		t.Fatal(m.Packs)
	}
	m.Settings.Source = "demo-pack"
	m.Start(ModeWord)
	if !slices.Contains(f.calls, "GET /api/practice?pack=demo-pack&from=0&limit=5") {
		t.Fatal(f.calls)
	}
	m.Settings.Source = "gone"
	m.LoadEntry()
	if m.Settings.Source != "demo-pack" {
		t.Fatal(m.Settings.Source)
	}
}
