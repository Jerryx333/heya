package english

import (
	"fmt"
	"math"
	"math/rand/v2"
	"strings"
	"time"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/features"
)

// Feature is English's entry in Heya (ui_apps.go's registry): its row under
// New task and 要事, opening in a column at the window's right, the task on
// the left going on.
var Feature = features.Feature{
	Name: "english", Title: func() string { return "English" }, Detail: func() string { return t().PageDetail }, Icon: iconBook, Top: true, RightPane: true, Events: []string{"circle-throw", "circle-seen"},
	New: func(fc features.Context) features.Page {
		m := NewModel(fc, time.Now)
		m.UseSettings(defaultSettingsFile())
		return &page{m: m, focus: true, seenTurn: -1}
	},
}

var (
	iconBook    = ui.MustParseSVG([]byte(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M5 4.5A1.5 1.5 0 0 1 6.5 3H19v15H6.5A1.5 1.5 0 0 0 5 19.5z"/><path d="M5 19.5A1.5 1.5 0 0 0 6.5 21H19"/><path d="m9 13 2.5-6 2.5 6M9.8 11h3.4"/></svg>`))
	iconSpeaker = ui.MustParseSVG([]byte(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/><path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11"/></svg>`))
	iconEye     = ui.MustParseSVG([]byte(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="3"/></svg>`))
	iconLeft    = ui.MustParseSVG([]byte(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M19 12H5M11 6l-6 6 6 6"/></svg>`))
	iconArrow   = ui.MustParseSVG([]byte(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14M13 6l6 6-6 6"/></svg>`))
	iconCheck   = ui.MustParseSVG([]byte(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="m8 12.5 2.7 2.7L16 9.8"/></svg>`))
	iconClose   = ui.MustParseSVG([]byte(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6 6 18"/></svg>`))
	iconGear    = ui.MustParseSVG([]byte(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg>`))
)

// page is English in the right column: the entry card, a round, the
// finished card, as the iPhone's but with the Mac's own keyboard. A round's
// screen, top to bottom: a bar with 「第 N/M 句」
// and a thin line, the streak, gear and ✕; the Chinese pinned under it;
// the slots in plain Geist, scrolled so the one being typed shows; the three
// actions at the bottom. Keys reach the slots only after a click in the
// column, as presses, with no input method.
type page struct {
	m                             *Model
	turn                          int  // the model's turn last drawn: a new one scrolls to its slot
	focus                         bool // take the keyboard focus in the next frame
	buildOpen                     bool
	settings                      bool // the settings panel is open
	voiceFocusKnown, voiceFocused bool
	reveal                        bool // scroll to the active slot in this frame
	storeOpen                     bool
	storeRemove                   string
	// A shake and the streak's bump play only for a wrong check and a streak
	// gone up on the screen in view, never as a screen or the page comes in
	//: mygo plays keyframes the first time
	// they're asked for, so they're asked for only once one has happened.
	// seen is the turn, wrongs and streak of the last frame, -1 unknown.
	seenTurn, seenWrongs, seenCombo int
	shake, bump                     bool
	active                          int
	// size is the page's own size in the last frame (the column's, or the
	// window's when it has one of its own), for the wide layout.
	w, h          float32
	effectPreview keySparkBurst
}

// A page in a window of its own can be far wider and taller than the column
// it was made for: past roomyFrom wide
// its parts keep to a readable width, centred, rather than stretch.
const (
	roomyFrom        = 680 // wide enough for the entry's two cards side by side
	entryOneWidth    = 600 // the entry with one card, 自由练 alone
	practiceMaxWidth = 720
	doneMaxWidth     = 520
	// gameScaleWidth is the page width a round's sizes are made for, and
	// gameScaleMax the most a wide page draws them larger.
	gameScaleWidth = 540
	gameScaleMax   = 1.35
)

// roomy says the page is wide enough for the wide layout.
func (p *page) roomy() bool { return p.w >= roomyFrom }

// gameScale is how much larger a round's prompt and slots are drawn on a
// wide page ( 要适配大屏): from its width alone, so
// nothing moves between screens; 1 in the column and small windows.
func (p *page) gameScale() float32 {
	if !p.roomy() {
		return 1
	}
	return min(max(p.w/gameScaleWidth, 1), gameScaleMax)
}

// Shown reads the entry card the first time, and wakes the sounds.
// Shown reads the entry card again each time it comes back (the iPhone may
// have carried on meanwhile), and wakes the sounds.
func (p *page) Shown() {
	p.focus = true
	p.voiceFocusKnown = false
	p.m.RefreshVoice()
	p.m.Sound.mute.Store(false)
	go p.m.Sound.Load(p.m.Settings.KeySound) // the sounds and the pack in memory before the first key
	p.m.Shown()
	if p.m.Phase == Loading {
		// A round request that never came back left the page stuck on 读取中…:
		// closing and reopening the column goes home and re-reads.
		p.m.Home()
	} else if !p.m.Loaded() || p.m.Phase == Failed || p.m.Phase == Outdated || p.m.Phase == Entry || p.m.Phase == Empty {
		p.m.LoadEntry()
	}
}

func (p *page) Hidden() {
	p.seenTurn, p.shake, p.bump = -1, false, false
	p.effectPreview = keySparkBurst{}
	p.m.Hidden()
	p.m.Sound.mute.Store(true)
}

// input takes the keys pressed in the column: letters, digits and
// punctuation go to the slots, Space and Return check a word, Delete goes
// back; ⌘' reads, ⌘; hides or shows the answer, ⌘→ next, ⌘← back, Esc out
// of the round. On the finished card Return is 再来一组.
func (p *page) input(ev ui.InputEvent) bool {
	if p.settings || p.buildOpen || p.storeOpen {
		return false
	} // Name fields keep their own keyboard input.
	// Some input sources deliver a curved quote as text instead of KeyQuote.
	// The straight one is left to KeyQuote: in a browser the same press comes
	// as both, and would type twice.
	if ev.Kind == ui.InputText && ev.Mods&(ui.Super|ui.Ctrl|ui.Alt) == 0 {
		chars := []rune(ev.Text)
		if len(chars) == 1 && chars[0] != '\'' && isApostrophe(chars[0]) && p.m.Phase == Typing {
			p.m.Type(chars[0])
			return true
		}
	}
	if ev.Kind != ui.InputKeyDown {
		return false
	}
	key := ev.Key
	if key == ui.KeyUnknown {
		key = ev.PhysicalKey // a layout that isn't Latin types by position
	}
	m := p.m
	if ev.Mods&ui.Cmd != 0 {
		switch key {
		case ui.KeyQuote:
			m.Read()
		case ui.KeySemicolon:
			m.ToggleHint()
		case ui.KeyRight:
			m.Skip()
		case ui.KeyLeft:
			m.Back()
		default:
			return false
		}
		return true
	}
	if ev.Mods&(ui.Ctrl|ui.Alt) != 0 {
		return false
	}
	switch m.Phase {
	case Done:
		switch key {
		case ui.KeyEnter, ui.KeySpace:
			m.Again()
		default:
			return false
		}
		return true
	case Typing:
	default:
		return false
	}
	switch {
	case ev.Mods&ui.Shift != 0 && key == ui.KeyQuote:
		m.Type('"') // A double quote is still ignored.
	case ev.Mods&ui.Shift != 0 && isDigit(key):
		m.Type('!') // Shift with a digit types punctuation: it doesn't count
	case key == ui.KeyBackspace:
		m.Delete()
	case key == ui.KeySpace:
		m.Space()
	case key == ui.KeyEnter:
		m.Submit()
	default:
		r, ok := keyRune(key)
		if !ok {
			return false
		}
		m.Type(r)
	}
	return true
}

func (p *page) View(c *ui.Context, col features.Colors) {
	p.watchVoiceFocus(c)
	if p.m.Throws.recordsOpen {
		ui.Column(c).Fill().Padding(14).Gap(12).Children(func() {
			if small(c, col, "records-close", t().PageExit).Clicked() {
				p.m.Throws.recordsOpen = false
			}
			ui.Scroll(c).Fill().Children(func() { p.circle(c, col) })
		})
		return
	}
	if p.turn != p.m.Turn() || p.active != p.m.Slots.Active {
		p.turn, p.active, p.reveal = p.m.Turn(), p.m.Slots.Active, true
	}
	p.watch()
	root := ui.Column(c).Fill().Background(col.Ground).
		Focusable().InputMethod(false).Label(t().PagePractice).HandleInput(p.input)
	if b := root.Bounds(); b.W > 0 {
		p.w, p.h = b.W, b.H
	}
	if p.focus {
		root.Focus()
		p.focus = false
	}
	// Esc is the window's too (a search, a draft): the column's, while it has the keys.
	if root.Shortcut(0, ui.KeyEscape) {
		p.escape()
	}
	if p.m.Settings.KeyEffect == "power" && !c.Preferences().ReduceMotion && len(p.m.keyBursts) > 0 && p.m.now().Sub(p.m.lastSparkKey) < 75*time.Millisecond {
		x := float32(1 + p.m.Keys%3)
		root.Translate(x, -x).Draw(func(pt *ui.Painter, _ ui.Rect) { pt.AnimationFrame() })
	}
	root.Children(func() {
		if p.storeOpen {
			p.storePanel(c, col)
			return
		}
		if p.buildOpen {
			p.buildPanel(c, col)
			return
		}
		if p.settings {
			p.settingsPanel(c, col)
			return
		}
		switch p.m.Phase {
		case Typing:
			p.practice(c, col)
		case Done:
			p.done(c, col)
		case Loading:
			p.loading(c, col)
		default:
			if !p.m.EntryReady() {
				p.loading(c, col)
				return
			}
			p.entry(c, col)
		}
	})
}

// practice is a round's screen.
func (p *page) practice(c *ui.Context, col features.Colors) {
	m := p.m
	q := m.Question()
	if q == nil {
		return
	}
	// Wide, the round keeps to a readable width in the middle, its prompt
	// and slots lower than under the top bar.
	ui.Column(c).Grow(1).FillWidth().AlignItems(ui.Center).Children(func() {
		ui.Column(c).Grow(1).FillWidth().MaxWidth(practiceMaxWidth).Children(func() {
			p.top(c, col)
			// Both regions are reserved before typing; revealing either card never
			// changes the prompt or the words' available space.
			ui.Box(c).Height(max(0, min(94, p.h-640))).Shrink(0).FillWidth().Children(func() {
				if m.HintShown {
					p.answerCard(c, col, q)
				}
			})
			p.gainNote(c, col)
			p.prompt(c, col, q)
			slots := ui.Box(c).FillWidth()
			if p.compactPractice() {
				slots.Grow(1).MinHeight(0)
			} else {
				slots.Height(p.slotsHeight()).Shrink(0)
			}
			slots.Children(func() {
				ui.Scroll(c).Fill().Children(func() {
					p.slots(c, col, q)
					if p.compactPractice() {
						ui.Column(c).FillWidth().Padding(8, 20).Children(func() { p.splitHelp(c, col) })
						p.memoryCardBody(c, col)
					}
				})
				if m.Settings.Particles {
					sparks(c, col, m.Rights, m.RightAt, q.Last())
				}
			})
			if !p.compactPractice() {
				ui.Box(c).Grow(1).MinHeight(0).FillWidth().Children(func() {
					p.memoryCard(c, col)
				})
			}
			p.sentenceContinue(c, col)
			p.throwOffer(c, col) // 扔给 X？
			if m.SaveError != "" {
				ui.Text(c, m.saveError()).FontSize(12).TextColor(col.Danger).Padding(4, 16)
			} else if m.Voice.Failed() {
				ui.Text(c, t().PageVoiceUnavailable).FontSize(12).TextColor(col.Ink2).Padding(4, 16)
			}
			// The typing cat  keeps its lane at the column's foot, on the keyboard's edge: the slots give it
			// the room (slotsHeight), so it covers neither a word nor a tool.
			if !p.compactPractice() {
				p.cat(c, col)
			}
		})
		p.keySparks(c)
	})
	p.toolbar(c, col)
}

func (p *page) sentenceContinue(c *ui.Context, col features.Colors) {
	// Reserve the line before answering so revealing it never moves the card or slots.
	ui.Row(c).FillWidth().Height(28).Shrink(0).Justify(ui.Center).AlignItems(ui.Center).Children(func() {
		if !p.m.sentenceNeedsContinue() {
			return
		}
		label := t().PageNextSentence
		b := ui.ButtonBase(c.Key("sentence-next")).Padding(4, 10).Label(label)
		b.Children(func() { ui.Text(c, label).FontSize(12).TextColor(col.Ink2).Unselectable() })
		if b.Clicked() {
			p.m.Skip()
		}
	})
}

// slotsHeight reserves three rows in the narrow column and two in wide windows, less the typing cat's lane up to 74
// points: the cat sits where the slots gave up its room, at the column's foot. A taller cat (up to 200 points
// in a wide window) takes the rest from 这句怎么记's visible room (it scrolls), never from the slots' rows.
func (p *page) slotsHeight() float32 {
	h := float32(300)
	if p.roomy() {
		h = max(180, p.h*0.28)
	}
	return max(150, h-min(p.catHeight(), 74))
}

// compactPractice keeps the first slot row ahead of the split help in short, narrow views.
func (p *page) compactPractice() bool { return p.h > 0 && p.h < 360 && !p.roomy() }

// top is ✕, 「第 N/M 句」 with a thin line and no percent, the streak beside the gear.
func (p *page) top(c *ui.Context, col features.Colors) {
	m := p.m
	ui.Row(c).FillWidth().Height(52).Padding(0, 10).Gap(10).AlignItems(ui.Center).Children(func() {
		ui.Column(c).Grow(1).Gap(5).Label(p.topLabel()).Children(func() { p.topLine(c, col) })
		if m.Settings.Combo && m.Combo >= 2 {
			p.combo(c, col)
		}
		if iconButton(c, col, "gear", iconGear, t().CardsSettings).Clicked() {
			if m.Circle != nil && m.Circle.Me != nil {
				m.CircleName = m.Circle.Me.Name
			}
			p.settings = true
		}
		if iconButton(c, col, "close", iconClose, t().PageExit).Clicked() {
			m.Close()
			p.focus = true
		}
	})
}

func (p *page) combo(c *ui.Context, col features.Colors) {
	_, tone, _ := ComboLevel(p.m.Combo)
	label := comboLabel(p.m.Combo) // no glow, as on the iPhone
	color := map[ComboTone]ui.Color{ToneOnline: col.Online, ToneAccent: col.Accent, ToneAmber: col.Amber}[tone]
	box := ui.Column(c.Key("combo")).AlignItems(ui.End).Label(t().PageCombo(p.m.Combo, label))
	if !p.bump {
		box.Children(func() {
			ui.Text(c, fmt.Sprintf("×%d", p.m.Combo)).FontSize(16).FontWeight(600).TextColor(color)
			ui.Text(c, label).FontSize(10).FontWeight(600).TextColor(color)
		})
		return
	}
	bump := box.Keyframes("bump", []ui.Keyframe{{At: 0, Value: 1.2}, {At: 260 * time.Millisecond, Value: 1, Ease: ui.EaseOut}},
		ui.KeyframeOptions{Run: uint64(p.m.Combo)})
	box.AnimatePose(ui.Pose{Scale: bump}, ui.Animation{Duration: time.Millisecond})
	box.Children(func() {
		ui.Text(c, fmt.Sprintf("×%d", p.m.Combo)).FontSize(16).FontWeight(600).TextColor(color)
		ui.Text(c, label).FontSize(10).FontWeight(600).TextColor(color)
	})
}

// prompt is the Chinese, pinned: a word or phrase large in the middle; the
// whole sentence a size down, centred; smaller when long. It keeps the
// room of its sentence's tallest screen, so the slots start where they did on
// the screen before: a shorter one sits in the middle of that room.
func (p *page) prompt(c *ui.Context, col features.Colors, q *Question) {
	size, weight := promptFont(q)
	size *= p.gameScale()
	align, items := ui.Center, ui.Center

	outer := ui.Column(c).FillWidth().Padding(4, 20, 12, 20).Gap(6).AlignItems(items).BorderWidth(0, 0, 1, 0).BorderColor(col.Line)
	outer.Children(func() {
		box := ui.Column(c).FillWidth().Justify(ui.Center).AlignItems(items)
		box.MinHeight(p.promptRoom(q, box.Bounds().W)).Children(func() {
			ui.Text(c, q.Step.Zh).FontSize(size).FontWeight(weight).TextColor(col.InkStrong).TextAlign(align).LineHeight(promptLine).Balance().MaxLines(promptLines).Ellipsis("…") // l10n:content 服务端课程内容，保留原文
		})
		if !p.compactPractice() {
			p.splitHelp(c, col)
		}
	})
}

const (
	promptLine  = 1.35
	promptLines = 6
)

// promptFont is the Chinese's size and weight on a screen.
func promptFont(q *Question) (size float32, weight int) {
	sentence := q.SentenceStep()
	n := len([]rune(q.Step.Zh))
	size, weight = 24, 600
	switch {
	case sentence && n > 70:
		size = 14.5 // longer still: smaller, never cut (标注 9)
	case sentence && n > 34:
		size = 16
	case sentence:
		size = 18
	case n > 14:
		size = 20
	}
	if sentence {
		weight = 500 // a size down and lighter, as on the iPhone (标注 4)
	}
	return size, weight
}

// promptRoom is the height the Chinese keeps on every screen of q's sentence:
// that of the tallest, its lines reckoned from the letters (a Chinese one as
// wide as its size, any other about half) in a column width wide — the last
// frame's, or the side's usual before there is one.
func (p *page) promptRoom(q *Question, width float32) float32 {
	if width <= 0 {
		width = 326
	}
	var room float32
	for i := range p.m.Questions {
		o := &p.m.Questions[i]
		if o.Item.ID != q.Item.ID {
			continue
		}
		size, _ := promptFont(o)
		size *= p.gameScale()
		var w float32
		for _, r := range o.Step.Zh {
			if r >= 0x2E80 {
				w += size
			} else {
				w += size * 0.56
			}
		}
		lines := min(promptLines, max(1, int(math.Ceil(float64(w/width)))))
		room = max(room, float32(lines)*size*promptLine)
	}
	return room
}

// slots are one per English word, about six a line in the column.
func (p *page) slots(c *ui.Context, col features.Colors, q *Question) {
	m := p.m
	row := ui.Row(c.Key(fmt.Sprint("slots", m.Turn()))).FillWidth().Wrap().GapX(10).GapY(6).Padding(22, 18, 24, 18).
		AlignItems(ui.Start). // a taller slot grows down, never lifting its hints and line off the others'
		Label(t().PageAnswer(len(m.Slots.Answer)))
	if k := p.gameScale(); k > 1 {
		row.GapX(10 * k).GapY(6 * k)
	}
	row.Justify(ui.Center)
	if m.Settings.Shake && p.shake {
		x := row.Keyframes("shake", []ui.Keyframe{{At: 0, Value: 0}, {At: 60 * time.Millisecond, Value: -5}, {At: 120 * time.Millisecond, Value: 5},
			{At: 180 * time.Millisecond, Value: -3}, {At: 240 * time.Millisecond, Value: 2}, {At: 320 * time.Millisecond, Value: 0}},
			ui.KeyframeOptions{Run: uint64(m.Wrongs)})
		row.Translate(x, 0)
	}
	shown := q.Shown()
	row.Children(func() {
		for i := range m.Slots.Answer {
			word := m.Slots.Answer[i]
			if i < len(shown) {
				word = shown[i]
			}
			p.slot(c, col, q, i, word)
		}
	})
}

// slot reserves its width from the answer alone. Input is centred and clipped;
// IPA and meanings keep their space while invisible until the screen is right.
func (p *page) slot(c *ui.Context, col features.Colors, q *Question, i int, word string) {
	m, s := p.m, &p.m.Slots
	wrong, right := s.Wrong[i], m.Settled
	active := i == s.Active && !m.Settled
	size := float32(26)
	k := p.gameScale()
	size *= k
	// An apostrophe may be left out  and is not a letter: won't has 4.
	label := t().PageWordLetters(i+1, len([]rune(strings.ReplaceAll(s.Answer[i], "'", ""))))
	switch {
	case wrong:
		label = t().PageWordWrong(i+1, s.Inputs[i])
		if s.ShowsAnswer() {
			label = t().PageWordCorrection(i+1, s.Inputs[i], word) // read out only once it's shown
		}
	case right:
		label = t().PageWordRight(i+1, word)
	}
	tok, _ := q.Token(i)
	box := ui.Column(c.Key(fmt.Sprint("slot", i))).Shrink(0).AlignItems(ui.Center).Gap(2).Label(label)
	if n := len([]rune(tok.Punct)); n > 0 { // room for the punctuation drawn past the slot; a comma fits the gap
		box.Margin(0, max(0, float32(n)*size*0.55-6), 0, 0)
	}
	if active && p.reveal {
		box.ScrollIntoView(ui.ScrollIntoViewOptions{Block: ui.ScrollCenter, Animation: &ui.Smooth})
		p.reveal = false
	}
	box.Children(func() {

		ui.Box(c).Children(func() {
			ui.Text(c, word).FontSize(size).FontWeight(600).Padding(0, 4*k).Invisible()
			if tok.Punct != "" {
				ui.Text(c, tok.Punct).FontSize(size).FontWeight(600).TextColor(col.Ink2).
					Absolute().LeftPercent(100).Top(0)
			}
			ui.Box(c).Absolute().Left(0).Right(0).Top(0).Bottom(0).ClipX().Children(func() {
				ui.Row(c).Absolute().LeftPercent(50).TranslatePercent(-50, 0).Top(0).Draw(func(_ *ui.Painter, r ui.Rect) {
					if m.sparkOrigins == nil {
						m.sparkOrigins = make(map[int]keySparkPoint)
						m.sparkLines = make(map[int]ui.Rect)
					}
					if m.sparkLines == nil {
						m.sparkLines = make(map[int]ui.Rect)
					}
					m.sparkLines[i] = r
					m.sparkOrigins[i] = keySparkPoint{float64(min(r.X+r.W, box.Bounds().X+box.Bounds().W)), float64(r.Y + r.H/2)}
				}).Children(func() {
					switch {
					case right:
						ui.Text(c, word).FontSize(size).FontWeight(600).TextColor(col.Online)
					case wrong && s.ShowsAnswer():
						answer := []rune(comparisonAnswer(s.Inputs[i], s.Answer[i]))
						for k, r := range []rune(s.Inputs[i]) {
							t := ui.Text(c, string(r)).FontSize(size).FontWeight(600)
							if k < len(answer) && answer[k] == r {
								t.TextColor(col.Ink2)
							} else {
								t.TextColor(col.Danger).Strikethrough()
							}
						}
					case wrong:
						ui.Text(c, s.Inputs[i]).FontSize(size).FontWeight(600).TextColor(col.Danger)
					default:
						ui.Text(c, s.Inputs[i]).FontSize(size).FontWeight(600).TextColor(col.InkStrong)
					}
					if active { // the caret: which slot the next key goes in, a wrong one too
						ui.Box(c).Width(2).Height(size).Background(col.Accent)
					}
				})
			})
		})
		line, h := col.Ink3, float32(1.5) // a shape, seen at 3:1; col.Line was all but gone
		switch {
		case wrong:
			line = col.Danger
		case right:
			line = col.Online
		case active:
			line = col.Accent
		}
		if active {
			h = 2.5 // the slot being typed, a wrong one too
		}
		// As tall under every slot, so the one being typed is no taller than
		// the rest and a second line of slots keeps its place.
		ui.Box(c).FillWidth().Height(2.5).Children(func() {
			ui.Box(c).FillWidth().Height(h).Background(line)
		})
		// The fixed-height placeholders are present in every frame; their
		// absolute texts cannot contribute to the answer's intrinsic width.
		for _, detail := range []struct {
			text    string
			enabled bool
			size    float32
		}{
			{tok.IPA, m.Settings.ShowIPA, 10.5},
		} {
			ui.Box(c).FillWidth().Height(18 * k).Children(func() {
				text := detail.text
				if detail.size == 10.5 && text != "" {
					text = "/" + text + "/"
				}
				v := ui.Text(c, text).FontSize(detail.size*k).TextColor(col.Ink2).NoWrap().
					Absolute().Top(0).LeftPercent(50).TranslatePercent(-50, 0)
				if !right || !detail.enabled {
					v.Invisible()
				}
			})
		}
	})
	if box.Clicked() {
		m.Select(i)
		p.focus = true
	}
}

// toolbar holds reading, answer visibility and next-screen controls.
func (p *page) toolbar(c *ui.Context, col features.Colors) {
	m := p.m
	ui.Column(c).FillWidth().Background(col.Nav).BorderWidth(1, 0, 0, 0).BorderColor(col.Line).AlignItems(ui.Center).Children(func() {
		// Its three keep together in a wide window, not at its far ends.
		narrow := p.entryWidth(c) < narrowWidth
		ui.Row(c).FillWidth().Height(44).Gap(6).Justify(ui.Center).AlignItems(ui.Center).Children(func() {
			read := t().CardsRead
			if m.Voice.Reading() {
				read = t().PageReading
			}
			hint := t().PageHideAnswer
			if !m.HintShown {
				hint = t().PageShowAnswer
			}
			if practiceButton(c, col, "read", read, false, narrow, iconSpeaker, cardShortcut("'", false)).Clicked() {
				m.Read()
				p.focus = true
			}
			if practiceButton(c, col, "hint", hint, false, narrow, iconEye, cardShortcut(";", false)).Clicked() {
				m.ToggleHint()
				p.focus = true
			}
			if practiceButton(c, col, "skip", t().CardsNext, true, narrow, iconArrow, cardShortcut("→", false)).Clicked() {
				m.Skip()
				p.focus = true
			}
		})
	})
}

func fade(c ui.Color, a float32) ui.Color {
	return ui.Color{R: c.R, G: c.G, B: c.B, A: uint8(float32(c.A) * a)}
}

// sparks are a small burst where a screen went right (example.invalid's
// ParticleBurst, fewer, 老板标注 11): over the words only, in the theme's
// colours, gone in a second.
func sparks(c *ui.Context, col features.Colors, n int, at time.Time, big bool) {
	tones := []ui.Color{col.Online, col.Accent, col.Amber}
	count := 10
	if big {
		count = 22
	}
	ui.Box(c.Key("sparks")).Absolute().Left(0).Top(0).Right(0).Bottom(0).IgnoreInput(true).AccessHidden(true).
		Draw(func(pt *ui.Painter, r ui.Rect) {
			t := pt.Now().Sub(at).Seconds()
			if n == 0 || t < 0 || t > 1.1 {
				return
			}
			rng := rand.New(rand.NewPCG(uint64(n), 7))
			ox, oy := r.X+r.W/2, r.Y+r.H*0.35
			fadeOut := float32(1 - t/1.1)
			for range count {
				angle := -math.Pi*rng.Float64() + (rng.Float64()-0.5)*0.6
				speed := 0.55 + rng.Float64()*0.6
				size := float32(5 + rng.Float64()*4)
				tone := tones[rng.IntN(len(tones))]
				d := speed * (1 - math.Exp(-3.2*t)) * 100
				x := ox + float32(math.Cos(angle)*d)
				y := oy + float32(math.Sin(angle)*d+70*t*t)
				pt.Fill(ui.Rect{X: x - size/2, Y: y - size/4, W: size, H: size / 2}, fade(tone, fadeOut), 1.5)
			}
			pt.AnimationFrame()
		})
}

func note(c *ui.Context, col features.Colors, text string) {
	ui.Text(c, text).FontSize(13.5).TextColor(col.Ink2)
}

// loading is the 读取中… screen while the entry fills or a round starts. A
// request that never answers used to leave no way out: the button (and
// Esc, see escape) go home, which drops the in-flight round's epoch.
func (p *page) loading(c *ui.Context, col features.Colors) {
	ui.Column(c).Fill().AlignItems(ui.Center).Justify(ui.Center).Gap(14).Children(func() {
		note(c, col, t().PageLoading)
		if small(c, col, "loading-home", t().PageBackHome).Clicked() {
			p.m.Home()
		}
	})
}

// escape closes the settings, leaves a round for the entry card, goes back
// to it from the finished card, or out of a stuck loading screen.
func (p *page) escape() {
	if p.storeOpen {
		p.storeOpen = false
		p.storeRemove = ""
		return
	}
	if p.buildOpen {
		p.buildOpen = false
		p.focus = true
		return
	}
	switch {
	case p.settings:
		p.settings = false
	case p.m.Phase == Typing:
		p.m.Close()
	case p.m.Phase == Done, p.m.Phase == Loading:
		p.m.Home()
	}
}

// watch notes a wrong check or the streak going up on the screen in view, so
// the shake and the bump play for it; a new screen (or a round resumed, its
// streak with it) starts calm.
func (p *page) watch() {
	m := p.m
	if p.seenTurn != m.Turn() {
		p.shake = false
	} else {
		if m.Wrongs > p.seenWrongs {
			p.shake = true
		}
		if m.Combo > p.seenCombo {
			p.bump = true
		}
	}
	p.seenTurn, p.seenWrongs, p.seenCombo = m.Turn(), m.Wrongs, m.Combo
}
