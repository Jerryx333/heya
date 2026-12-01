package english

import (
	"fmt"
	"image/png"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

func julebuItem() Item {
	tokens := []Token{{Text: "I", IPA: "aɪ", Zh: "我"}, {Text: "like", IPA: "laɪk", Zh: "喜欢"}, {Text: "fresh", IPA: "freʃ", Zh: "新鲜的"}, {Text: "apples", IPA: "ˈæpəlz", Zh: "苹果"}}
	return Item{ID: "julebu", Text: "I like fresh apples", Zh: "我喜欢新鲜的苹果", Tokens: tokens,
		Steps:  []Step{{Text: "I", Kind: "word", Zh: "我", Tokens: tokens[:1]}, {Text: "like", Kind: "word", Zh: "喜欢", Tokens: tokens[1:2]}, {Text: "fresh apples", Kind: "phrase", Zh: "新鲜的苹果", Tokens: tokens[2:]}},
		Memory: &Memory{Blocks: []string{"I", "like", "fresh apples"}, Zh: []MemoryZh{{Text: "我", Block: 0}, {Text: "喜欢", Block: 1}, {Text: "新鲜的苹果", Block: 2}}, Notes: []MemoryNote{{Block: 0, Text: "I 是我。"}, {Block: 2, Text: "fresh 放在 apples 前面，英文把形容词放在名词前面来说明苹果是新鲜的。"}}}}
}

// Every rendered frame, including comparison and oversize inputs, uses the
// original geometry. Oversize input is injected because Slots caps typed words.
func TestJulebuScreenStableFrames(tb *testing.T) {
	for _, size := range [][2]int{{1200, 860}, {420, 700}} {
		for _, sentence := range []bool{false, true} {
			name := "phrase"
			if sentence {
				name = "sentence"
			}
			tb.Run(fmt.Sprintf("%dx%d-%s", size[0], size[1], name), func(tb *testing.T) {
				m := quiet(serve(`{}`), nil)
				m.begin([]Item{julebuItem()}, ModeWord, 0)
				m.Phase = Typing
				if sentence {
					m.show(len(m.Questions)-1, false)
				}
				// Keep scheduled settlement pending while inspecting every frame.
				var jobs []func()
				m.fc.Run = func(fn func()) { jobs = append(jobs, fn) }
				m.Settings.Shake = false
				p := &page{m: m}
				tt := ui.NewTester(func(c *ui.Context) { p.View(c, warmDark()) }, size[0], size[1])
				var baseline []ui.Rect
				frame := func() {
					tt.Frame()
					tt.Advance(time.Second)
					tt.Frame()
					prompt, ok := tt.Find(m.Question().Step.Zh)
					if !ok {
						tb.Fatal("prompt missing")
					}
					rects := []ui.Rect{prompt}
					for i, w := range m.Slots.Answer {
						label := tEnglishSlot(m, i, w)
						r, ok := tt.Find(label)
						if !ok {
							tb.Fatal("slot missing", label)
						}
						rects = append(rects, r)
					}
					if baseline == nil {
						baseline = rects
						return
					}
					if rects[0].Y != baseline[0].Y {
						tb.Fatal("prompt moved", baseline, rects)
					}
					for i := 1; i < len(rects); i++ {
						a, b := baseline[i], rects[i]
						if a.X != b.X || a.Y != b.Y || a.W != b.W {
							tb.Fatal("slot moved", i, a, b)
						}
					}
				}
				shot := func(state string) {
					if dir := os.Getenv("HEYA_SHOT"); dir != "" {
						if err := os.MkdirAll(dir, 0700); err != nil {
							tb.Fatal(err)
						}
						f, err := os.Create(filepath.Join(dir, fmt.Sprintf("%dx%d-%s-%s.png", size[0], size[1], name, state)))
						if err != nil {
							tb.Fatal(err)
						}
						if err = png.Encode(f, tt.Image()); err != nil {
							tb.Fatal(err)
						}
						if err = f.Close(); err != nil {
							tb.Fatal(err)
						}
					}
				}
				frame()
				for i, w := range m.Question().Shown() {
					tok, _ := m.Question().Token(i)
					for _, text := range []string{w, "/" + tok.IPA + "/", tok.Zh} {
						if _, visible := tt.Find(text); visible && text != m.Question().Step.Zh {
							tb.Fatal("typing leaks answer", text)
						}
					}
				}
				if err := tt.Click(t().PageShowAnswer); err != nil {
					tb.Fatal(err)
				}
				frame()
				if !m.HintShown {
					tb.Fatal("answer not shown")
				}
				if err := tt.Click(t().PageHideAnswer); err != nil {
					tb.Fatal(err)
				}
				frame()
				answer := strings.Join(m.Slots.Answer, "")
				for _, r := range answer[:len(answer)/2] {
					m.Type(r)
					frame()
				}
				shot("typing")
				for n := 0; n < 3; n++ {
					m.Slots.Inputs[0] = "x"
					m.Submit()
					frame()
				}
				if !m.HintShown || !m.Slots.ShowsAnswer() {
					tb.Fatal("third wrong did not show answer")
				}
				shot("wrong-three")
				m.Slots.Inputs[0] = m.Slots.Answer[0] + "xxx"
				frame()
				// Clear and retype through the unchanged public input path.
				m.Slots.Inputs = make([]string, len(m.Slots.Answer))
				m.Slots.Wrong = map[int]bool{}
				m.Select(0)
				for _, r := range answer {
					m.Type(r)
					frame()
				}
				if !m.Settled {
					tb.Fatal("not settled")
				}
				for i := range m.Slots.Answer {
					tok, _ := m.Question().Token(i)
					if !tt.HasText("/" + tok.IPA + "/") {
						tb.Fatal("settled IPA missing", tok)
					}
				}
				if sentence && !tt.HasText(t().MemoryCardTitle) {
					tb.Fatal("memory missing")
				}

				shot("settled")
				m.Hidden()
			})
		}
	}
}

func tEnglishSlot(m *Model, i int, w string) string {
	if m.Slots.Wrong[i] {
		if m.Slots.ShowsAnswer() {
			return t().PageWordCorrection(i+1, m.Slots.Inputs[i], m.Question().Shown()[i])
		}
		return t().PageWordWrong(i+1, m.Slots.Inputs[i])
	}
	if m.Settled {
		return t().PageWordRight(i+1, m.Question().Shown()[i])
	}
	return t().PageWordLetters(i+1, len([]rune(strings.ReplaceAll(w, "'", ""))))
}

func TestJulebuSentenceWaits(tb *testing.T) {
	for _, next := range []string{"space", "enter", "button"} {
		m := quiet(serve(`{}`), nil)
		m.begin([]Item{julebuItem()}, ModeSentence, 0)
		m.Phase = Typing
		before := m.Index
		typeText(m, "I like fresh apples") // quiet executes the complete settle timer synchronously.
		if !m.Settled || m.Index != before || m.Phase != Typing {
			tb.Fatal("sentence advanced automatically")
		}
		switch next {
		case "space":
			m.Space()
		case "enter":
			m.Submit()
		default:
			m.Skip()
		}
		if m.Phase != Done {
			tb.Fatal(next, "did not advance")
		}
	}
}

func TestMemoryVisibleBeforeTyping(tb *testing.T) {
	m := quiet(serve(`{}`), nil)
	m.begin([]Item{julebuItem()}, ModeWord, 0)
	m.Phase = Typing
	p := &page{m: m}
	tt := ui.NewTester(func(c *ui.Context) { p.View(c, warmDark()) }, 420, 700)
	tt.Frame()
	tt.Frame()
	if !tt.HasText(t().MemoryCardTitle) {
		tb.Fatal("memory card missing on first typing screen")
	}
}

// Walk the same sentence through every screen, without running auto-advance
// timers. Each screen has its own answer-sized slots; its frames must match
// that screen's first frame, while the card and prompt stay fixed throughout.
func TestJulebuStableFrames(tb *testing.T) {
	for _, size := range [][2]int{{1200, 860}, {420, 700}} {
		tb.Run(fmt.Sprintf("%dx%d", size[0], size[1]), func(tb *testing.T) {
			m := quiet(serve(`{}`), nil)
			m.begin([]Item{julebuItem()}, ModeWord, 0)
			m.Phase = Typing
			m.fc.Run = func(func()) {}
			m.Settings.Shake = false
			p := &page{m: m}
			tt := ui.NewTester(func(c *ui.Context) { p.View(c, warmDark()) }, size[0], size[1])
			// A tall card-only view checks every rendered note and English text,
			// including content below the practice region's scroll viewport.
			contents := ui.NewTester(func(c *ui.Context) { p.memoryCard(c, warmDark()) }, size[0], 1600)
			var card, fullCard ui.Rect
			var slotsY float32
			shot := func(state string) {
				if dir := os.Getenv("HEYA_SHOT"); dir != "" {
					if err := os.MkdirAll(dir, 0700); err != nil {
						tb.Fatal(err)
					}
					f, err := os.Create(filepath.Join(dir, fmt.Sprintf("%dx%d-%s.png", size[0], size[1], state)))
					if err != nil {
						tb.Fatal(err)
					}
					err = png.Encode(f, tt.Image())
					closeErr := f.Close()
					if err != nil {
						tb.Fatal(err)
					}
					if closeErr != nil {
						tb.Fatal(closeErr)
					}
				}
			}
			for qi := range m.Questions {
				if qi > 0 {
					m.advance()
				}
				var slots []ui.Rect
				var promptY float32
				frame := func() {
					tt.Frame()
					tt.Advance(time.Second)
					tt.Frame()
					r, ok := tt.Find(t().MemoryCardTitle)
					if !ok {
						tb.Fatal("missing card", qi)
					}
					prompt, ok := tt.Find(m.Question().Step.Zh)
					if !ok {
						tb.Fatal("missing prompt")
					}
					if card.W == 0 {
						card = r
						slotRegion, _ := tt.Find(t().PageAnswer(len(m.Slots.Answer)))
						slotsY = slotRegion.Y
					}
					slotRegion, _ := tt.Find(t().PageAnswer(len(m.Slots.Answer)))
					if slots == nil {
						promptY = prompt.Y
					}
					if r != card || prompt.Y != promptY || slotRegion.Y != slotsY {
						tb.Fatal("sentence geometry changed", qi, card, r, promptY, prompt)
					}
					var now []ui.Rect
					for i, w := range m.Slots.Answer {
						r, ok := tt.Find(tEnglishSlot(m, i, w))
						if !ok {
							tb.Fatal("missing slot", qi, i)
						}
						now = append(now, r)
					}
					if slots == nil {
						slots = now
					}
					for i, r := range now {
						if r.X != slots[i].X || r.Y != slots[i].Y || r.W != slots[i].W {
							tb.Fatal("slot moved", qi, i, slots[i], r)
						}
					}
					st, _ := m.Memory()
					contents.Frame()
					contents.Frame()
					full, ok := contents.Find(t().MemoryCardTitle)
					if !ok {
						tb.Fatal("full card missing")
					}
					if fullCard.W == 0 {
						fullCard = full
					}
					if full != fullCard {
						tb.Fatal("full card resized", fullCard, full)
					}
					for _, note := range st.Memory.Notes {
						_, visible := contents.Find(note.Text)
						if visible != st.Typed[note.Block] {
							tb.Fatal("note visibility", qi, note.Block, visible)
						}
					}
					for b, block := range st.Memory.Blocks {
						_, visible := contents.Find(block)
						if visible != st.Typed[b] {
							tb.Fatal("block visibility", qi, b, visible, st.Typed)
						}
						if !st.Typed[b] {
							if _, ok := tt.Access(t().MemoryCardBlock(b+1, block)); ok {
								tb.Fatal("untyped accessible answer", b)
							}
						}
					}
				}
				frame()
				if qi == 0 {
					shot("untyped")
				}
				if qi == 1 {
					shot("first-block")
				}
				// Turning off the card leaves the whole region and all slots in place.
				m.Settings.ShowMemory = false
				tt.Frame()
				tt.Frame()
				if tt.HasText(t().MemoryCardTitle) {
					tb.Fatal("disabled card rendered")
				}
				pr, _ := tt.Find(m.Question().Step.Zh)
				if pr.Y != promptY {
					tb.Fatal("disabled moved prompt")
				}
				for i, w := range m.Slots.Answer {
					r, _ := tt.Find(tEnglishSlot(m, i, w))
					if r != slots[i] {
						tb.Fatal("disabled moved slot")
					}
				}
				m.Settings.ShowMemory = true
				frame()
				m.ToggleHint()
				frame()
				m.ToggleHint()
				frame()
				for n := 0; n < 3; n++ {
					m.Slots.Inputs[0] = "x"
					m.Submit()
					frame()
				}
				if !m.HintShown {
					tb.Fatal("third wrong did not open answer")
				}
				m.ToggleHint()
				frame()
				m.Slots.Inputs = make([]string, len(m.Slots.Answer))
				m.Slots.Wrong = map[int]bool{}
				m.Select(0)
				for _, r := range strings.Join(m.Slots.Answer, "") {
					m.Type(r)
					frame()
				}
				if !m.Settled {
					tb.Fatal("not settled", qi)
				}
				if m.Question().SentenceStep() {
					tb.Logf("unchanged card: visible=%+v full=%+v", card, fullCard)
					shot("sentence-settled")
				}
			}
			m.Hidden()
		})
	}
}

func TestMemorySettingDefaults(tb *testing.T) {
	if !DefaultSettings().ShowMemory {
		tb.Fatal("default off")
	}
	file := filepath.Join(tb.TempDir(), "english.json")
	for _, data := range []string{`{"showIpa":false}`, `{"showMemory":false}`, `{"showMemory":true}`} {
		if err := os.WriteFile(file, []byte(data), 0600); err != nil {
			tb.Fatal(err)
		}
		want := !strings.Contains(data, `"showMemory":false`)
		s := LoadSettings(file)
		if s.ShowMemory != want {
			tb.Fatal(data, s.ShowMemory)
		}
		s.Save(file)
		if LoadSettings(file).ShowMemory != want {
			tb.Fatal("save lost setting")
		}
	}
}

func TestMemorySkippedBlocksStayHiddenOnSentence(tb *testing.T) {
	m := quiet(serve(`{}`), nil)
	m.begin([]Item{julebuItem()}, ModeWord, 0)
	m.Phase = Typing
	m.show(len(m.Questions)-1, false)
	st, ok := m.Memory()
	if !ok || st.TypedCount() != 0 {
		tb.Fatal("skipped blocks revealed", st)
	}
	p := &page{m: m}
	tt := ui.NewTester(func(c *ui.Context) { p.memoryCard(c, warmDark()) }, 420, 1200)
	for _, hint := range []bool{false, true} {
		m.HintShown = hint
		tt.Frame()
		tt.Frame()
		for _, block := range st.Memory.Blocks {
			if _, ok := tt.Find(block); ok {
				tb.Fatal("untyped English visible", block, hint)
			}
		}
	}
}
