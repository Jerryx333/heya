package english

import (
	"image/png"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/features"
)

// A page in a window of its own lays out wide past roomyFrom and stays as
// the column has it below.
func TestWideLayout(t *testing.T) {
	m, p, col := widePage()
	for _, tc := range []struct {
		w     int
		roomy bool
	}{{420, false}, {760, true}} {
		tt := ui.NewTester(func(c *ui.Context) { p.View(c, col) }, tc.w, 700)
		tt.Frame()
		tt.Frame()
		if p.roomy() != tc.roomy || !tt.HasText("自由练") || tt.HasText("今天的 3 句") || tt.HasText("换积木：看句子怎么变") {
			t.Fatalf("width %d: roomy %v, texts %v", tc.w, p.roomy(), tt.Texts())
		}
	}
	m.Start(ModeWord)
	tt := ui.NewTester(func(c *ui.Context) { p.View(c, col) }, 760, 700)
	tt.Frame()
	tt.Frame()
	if !tt.HasText("动词：是") || !tt.HasText("这句怎么记") {
		t.Fatal(tt.Texts())
	}
}

// widePage is an free-practice entry, in Heya's warm light theme.
func widePage() (*Model, *page, features.Colors) {
	f := &fake{answer: func(method, path string, _ []byte) ([]byte, error) {
		switch {
		case method == "POST":
			return []byte(`{"ok":true,"today":{"typed":2,"seconds":120,"streak":1}}`), nil
		case path == "/api/packs":
			return []byte(testCatalog), nil
		case path == "/api/practice?pack=test&from=0&limit=5":
			return []byte(`{"version":1,"items":[{"id":"a","text":"Is the board live in production too?","zh":"生产环境上的看板也上线了吗？","steps":[{"text":"Is","kind":"word","zh":"动词：是"},{"text":"board","kind":"word","zh":"看板"}],"memory":{"blocks":["Is the board","live in production","too?"],"zh":[{"text":"生产环境上的","block":1},{"text":"看板","block":0},{"text":"也上线了","block":2},{"text":"吗","block":0},{"text":"？","block":-1}],"notes":[{"block":0,"text":"中文句尾一个「吗」，英文把 Is 提到句首。"},{"block":1,"text":"「在生产环境上」中文放前面，英文放到后面。"}]}},{"id":"b","text":"Did you give the icon a background?","zh":"你给图标设了背景色吗？","steps":[{"text":"icon","kind":"word","zh":"图标"}]},{"id":"c","text":"What if the user opens this link on a computer?","zh":"要是用户在电脑上打开这个链接呢？","steps":[{"text":"link","kind":"word","zh":"链接"},{"text":"opens this link","kind":"phrase","zh":"打开这个链接"}],"tokens":[{"text":"What","ipa":"wʌt"},{"text":"if","ipa":"ɪf"},{"text":"the","ipa":"ðə"},{"text":"user","ipa":"ˈjuːzər"},{"text":"opens","ipa":"ˈoʊpənz"},{"text":"this","ipa":"ðɪs"},{"text":"link","ipa":"lɪŋk"},{"text":"on","ipa":"ɑːn"},{"text":"a","ipa":"ə"},{"text":"computer?","ipa":"kəmˈpjuːtər"}]}]}`), nil
		case path == "/api/circle":
			return []byte(circleFixture), nil
		}
		return []byte(`{"version":1,"session":null,"today":{"typed":2,"seconds":120,"streak":1}}`), nil
	}}
	m := quiet(f, nil)
	m.LoadEntry()
	m.RefreshCircle()
	m.entryShown = true
	p := &page{m: m}
	col := features.Colors{Ground: ui.Hex("#FAF6F0"), Card: ui.Hex("#FFFDF9"), Card2: ui.Hex("#F3ECE3"), Line: ui.RGBA(0x6E, 0x50, 0x32, 0.13), ButtonLine: ui.RGBA(0x6E, 0x50, 0x32, 0.22), Nav: ui.Hex("#F3ECE3"), Ink: ui.Hex("#2B2420"), InkStrong: ui.Hex("#1F1A17"), Ink2: ui.Hex("#76695E"), Ink3: ui.Hex("#8A7C70"), Accent: ui.Hex("#BA4A2A"), OnAccent: ui.Hex("#FFFFFF"), Online: ui.Hex("#5F8A6A"), Amber: ui.Hex("#B07A2E")}
	return m, p, col
}

// TestWideShots: HEYA_SHOT=<目录> writes the entry and a round at the column's size and two window sizes, zoomed as Heya zooms them.
func TestWideShots(tb *testing.T) {
	dir := os.Getenv("HEYA_SHOT")
	for _, dark := range []bool{false, true} {
		m, p, col := widePage()
		if dark {
			col = warmDark()
		}
		shot := func(name string, w, h int, z float32) {
			tt := ui.NewTester(func(c *ui.Context) {
				c.SetZoom(z)
				ui.Row(c).Fill().Background(col.Ground).Justify(ui.Center).AlignItems(ui.Stretch).Children(func() {
					ui.Column(c).Grow(1).FillHeight().MaxWidth(1100).Children(func() { p.View(c, col) })
				})
			}, w, h)
			tt.SetDark(dark)
			tt.Frame()
			tt.Frame()
			if dir != "" {
				filename := name
				if dark {
					filename = "dark-" + filename
				}
				file, err := os.Create(filepath.Join(dir, filename))
				if err != nil {
					tb.Fatal(err)
				}
				defer file.Close()
				if err := png.Encode(file, tt.Image()); err != nil {
					tb.Fatal(err)
				}
			}
			if name == "practice-tiny-200.png" {
				slot, ok := tt.Find(tEnglishSlot(m, 0, m.Slots.Answer[0]))
				bar, barOK := tt.AccessByRole(ui.RoleButton, t().CardsRead)
				if !ok || !barOK || slot.H <= 0 || slot.Y+slot.H > bar.Bounds.Y {
					tb.Errorf("first input slot %v (found %v) must fit above toolbar button %v (found %v)", slot, ok, bar.Bounds, barOK)
					return
				}
				tt.Scroll(slot.X+slot.W/2, slot.Y+slot.H/2, 0, float32(h))
				help, ok := tt.AccessByRole(ui.RoleButton, t().SplitHelpOK)
				if !ok || help.Bounds.H <= 0 || help.Bounds.Y+help.Bounds.H > bar.Bounds.Y {
					tb.Errorf("split help button %v (found %v) must be reachable above toolbar %v after scrolling", help.Bounds, ok, bar.Bounds)
				}
			}
		}
		shot("entry-tiny.png", 380, 480, 1)
		shot("entry-mid.png", 600, 700, 1)
		shot("entry-tiny-200.png", 440, 600, 2)
		shot("entry-small.png", 440, 820, 1)
		shot("entry-big.png", 1100, 900, 1.5)
		shot("entry-huge.png", 1600, 1000, 1.67)
		m.Start(ModeWord)
		// 老板  的窗口：自由练第一句的单词步带「这句怎么记」卡。
		shot("owner-word.png", 1512, 856, 1.5)
		shot("owner-word-column.png", 420, 800, 1)
		for q := m.Question(); q != nil && !q.SentenceStep(); q = m.Question() {
			m.advance()
		}
		shot("owner-sentence.png", 1512, 856, 1.5)
		shot("owner-sentence-column.png", 420, 800, 1)
		m.Skip()
		m.advance()
		shot("practice-tiny.png", 380, 480, 1)
		shot("practice-mid.png", 600, 700, 1)
		shot("practice-tiny-200.png", 440, 600, 2)
		shot("practice-small.png", 440, 820, 1)
		shot("practice-big.png", 1100, 900, 1.5)
		shot("practice-huge.png", 1600, 1000, 1.67)

		// The game itself: a whole sentence
		// with its hints, a few letters typed.
		for i := 0; i < 20; i++ {
			if q := m.Question(); q != nil && q.SentenceStep() && q.Item.ID == "c" {
				break
			}
			m.Skip()
			m.advance()
		}
		typeText(m, "What if th")
		shot("game-tiny.png", 380, 480, 1)
		shot("game-column.png", 420, 900, 1)
		shot("game-mid.png", 600, 700, 1)
		shot("game-big.png", 1100, 900, 1.5)
		shot("game-huge.png", 1600, 1000, 1.67)
	}
}

// A round's prompt and slots are drawn larger on a wide page only, by its
// width, up to gameScaleMax.
func TestGameScale(t *testing.T) {
	for _, tc := range []struct{ w, want float32 }{{420, 1}, {600, 1}, {680, 680.0 / gameScaleWidth}, {733, gameScaleMax}, {1000, gameScaleMax}} {
		p := &page{w: tc.w}
		if got := p.gameScale(); got != tc.want {
			t.Errorf("gameScale at %v = %v, want %v", tc.w, got, tc.want)
		}
	}
}

// TestMeaningDoesNotWidenSlots: under the active word a long Chinese meaning
// ("fun" → 乐趣；好玩) used to be a normal Text in the slot's column, so it
// stretched that slot and, because a phrase row is centred, shifted every
// slot left and right as Active moved. Meanings are no longer rendered
//, even when the legacy ShowMeaning setting is true.
func TestMeaningDoesNotWidenSlots(tb *testing.T) {
	item := Item{
		ID:   "fun",
		Text: "We do it for fun.",
		Zh:   "我们为了好玩才做的。",
		Steps: []Step{{
			Text: "for fun",
			Kind: "phrase",
			Zh:   "为了好玩",
			Tokens: []Token{
				{Text: "for", IPA: "fɔr", Zh: "为了"},
				{Text: "fun", IPA: "fʌn", Zh: "乐趣；好玩"},
			},
		}},
		Tokens: []Token{
			{Text: "We", IPA: "wi"}, {Text: "do", IPA: "du"}, {Text: "it", IPA: "ɪt"},
			{Text: "for", IPA: "fɔr"}, {Text: "fun", IPA: "fʌn"},
		},
	}
	m := quiet(serve(`{}`), nil)
	m.begin([]Item{item}, ModeWord, 0)
	m.Phase = Typing
	m.Settings.ShowMeaning = true
	if len(m.Slots.Answer) < 2 {
		tb.Fatalf("want a phrase of two slots, got %v", m.Slots.Answer)
	}
	p := &page{m: m}
	tt := ui.NewTester(func(c *ui.Context) { p.View(c, buildColors()) }, 420, 700)

	var first []ui.Rect
	for active := range m.Slots.Answer {
		m.Select(active)
		tt.Frame()
		tt.Advance(600 * time.Millisecond) // a scroll to the active slot has ended
		tt.Frame()
		var frame []ui.Rect
		for i, w := range m.Slots.Answer {
			r, ok := tt.Find(t().PageWordLetters(i+1, len([]rune(w))))
			if !ok {
				tb.Fatalf("active %d: no slot %d", active, i)
			}
			frame = append(frame, r)
		}
		if active == 0 {
			first = frame
			continue
		}
		for i, r := range frame {
			if r.X != first[i].X || r.W != first[i].W {
				tb.Fatalf("active moved to slot %d: slot %d is x=%v w=%v, but in the first frame it was x=%v w=%v",
					active, i, r.X, r.W, first[i].X, first[i].W)
			}
		}
	}
}

// A wide window as short as 老板's (1512×856 at 1.5×,  「效果很差」)
// shows the whole 这句怎么记 card above the toolbar, and its slots stay
// where they were from the word screen to the sentence's.
func TestWideMemoryCardFits(tb *testing.T) {
	m, p, col := widePage()
	m.Start(ModeWord)
	tt := ui.NewTester(func(c *ui.Context) { p.View(c, col) }, 1008, 571)
	at := func() float32 {
		tt.Frame()
		tt.Frame()
		note, ok := tt.Find("记法")
		bar, ok2 := tt.Find("朗读")
		if !ok || !ok2 || note.H == 0 || note.Y+note.H > bar.Y {
			tb.Fatalf("记法 %v under the toolbar %v", note, bar)
		}
		r, _ := tt.Find("Is")
		return r.Y
	}
	tt.Frame()
	if _, ok := tt.Find(t().MemoryCardTitle); !ok {
		tb.Fatal("card missing while typing")
	}
	for q := m.Question(); q != nil && !q.SentenceStep(); q = m.Question() {
		m.advance()
	}
	tt.Frame()
	tt.Frame()
	before, _ := tt.Find(t().PageAnswer(len(m.Slots.Answer)))
	m.Settled = true
	at()
	after, _ := tt.Find(t().PageAnswer(len(m.Slots.Answer)))
	if before != after {
		tb.Fatal("card moved slots", before, after)
	}
}
