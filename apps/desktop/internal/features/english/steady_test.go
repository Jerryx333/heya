package english

import (
	"encoding/json"
	"fmt"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

// steady is a sentence whose screens differ as much as they do: a word's
// Chinese of one line, a phrase's of two, the sentence's of three; slots on
// one line and on two; the IPA over them; a card of three blocks.
const steady = `{"id":"x","text":"I fixed the bug on the server, so you can test it again now.",
 "zh":"我昨天晚上已经在服务器上把那个 bug 修好了，所以你现在可以在你自己的手机上再重新测一次了。",
 "steps":[{"text":"fixed","kind":"word","zh":"修好了"},
  {"text":"fixed the bug on the server","kind":"phrase","zh":"昨天晚上已经在服务器上把那个 bug 修好了"},
  {"text":"can test it again","kind":"phrase","zh":"可以再测一次"}],
 "tokens":[{"text":"I","ipa":"aɪ"},{"text":"fixed","ipa":"fɪkst"},{"text":"the","ipa":"ðə"},{"text":"bug","ipa":"bʌɡ"},{"text":"on","ipa":"ɑn"},
  {"text":"the","ipa":"ðə"},{"text":"server","ipa":"ˈsɝvɚ","punct":","},{"text":"so","ipa":"soʊ"},{"text":"you","ipa":"ju"},{"text":"can","ipa":"kæn"},
  {"text":"test","ipa":"tɛst"},{"text":"it","ipa":"ɪt"},{"text":"again","ipa":"əˈɡɛn"},{"text":"now","ipa":"naʊ","punct":"."}],
 "memory":{"blocks":["I fixed the bug","on the server,","so you can test it again now."],
  "zh":[{"text":"我昨天晚上已经","block":0},{"text":"在服务器上","block":1},{"text":"把那个 bug 修好了","block":0},{"text":"，","block":-1},{"text":"所以你现在可以在你自己的手机上再重新测一次了","block":2},{"text":"。","block":-1}],
  "notes":[{"block":0,"text":"中文只说「修好了」，英文要补上 the bug。"},{"block":1,"text":"「在服务器上」在动词前，英文放句尾。"},{"block":2,"text":"again 和 now 都放在句尾，先 again 后 now。"}]}}`

func steadyPage(tb *testing.T, height int) (*Model, *ui.Tester) {
	var item Item
	if err := json.Unmarshal([]byte(steady), &item); err != nil {
		tb.Fatal(err)
	}
	other := item
	other.ID = "y"
	m := quiet(serve(`{}`), nil)
	m.begin([]Item{item, other}, ModeWord, 0)
	m.Phase = Typing
	m.Settings.HideSplitHelp = true // the one-time card on how a sentence is cut  is put away: these are about the slots and the memory card
	p := &page{m: m}
	return m, ui.NewTesterWith(func(c *ui.Context) { p.View(c, buildColors()) }, 366, height, ui.TesterOptions{Dark: true})
}

// The slots keep their place and size while a screen is typed, whole in their
// room, and start at the same height on every screen of a sentence, in a tall
// window and in one too short for the card ( 「这个打字的地方经常会抖动，
// 变大变小」): the line under the slot being typed made it a point taller than
// the rest, the Chinese over them was a line or three, and the card took the
// slots' room.
func TestSlotsKeepTheirPlace(tb *testing.T) {
	for _, height := range []int{760, 600} {
		m, tt := steadyPage(tb, height)
		var top float32
		lines := 0
		for qi := range m.Questions {
			if m.Questions[qi].Item.ID != "x" {
				break
			}
			m.show(qi, false)
			look := func() string {
				tt.Frame()
				tt.Advance(600 * time.Millisecond) // a scroll to the slot being typed has ended
				tt.Frame()
				row, ok := tt.Find(t().PageAnswer(len(m.Slots.Answer)))
				if !ok {
					tb.Fatal(height, qi, "no slots")
				}
				if qi == 0 {
					top = row.Y
				} else if row.Y != top {
					tb.Fatalf("height %d screen %d: the slots start at %v, the first screen's at %v", height, qi, row.Y, top)
				}
				if _, ok := tt.Find(t().MemoryCardTitle); !ok {
					tb.Fatal("memory card missing while typing")
				}
				s := ""
				ys := map[float32]bool{}
				var tall float32
				for i, w := range m.Slots.Answer {
					r, ok := tt.Find(t().PageWordLetters(i+1, len([]rune(w))))
					if !ok {
						tb.Fatal(height, qi, i, "no slot")
					}
					if i == 0 {
						tall = r.H
					}
					// Whole: as tall as the first (Find gives what shows of a slot cut off), and over the card.
					// 50, not 60: the meaning line under each slot is gone, a slot is ~55 tall.
					if r.H < 50 || r.H < tall-0.01 || r.H > tall+0.01 {
						tb.Fatalf("height %d screen %d: slot %d %v is cut off (the first is %v tall)", height, qi, i, r, tall)
					}
					ys[r.Y] = true
					s += fmt.Sprint(r)
				}
				lines = max(lines, len(ys))
				return s
			}
			was := look()
			for wi, w := range m.Slots.Answer {
				if wi == len(m.Slots.Answer)-1 {
					break // the last word's last key checks the screen
				}
				for _, r := range w {
					m.Type(r)
				}
				m.Space()
				if now := look(); now != was {
					tb.Fatalf("height %d screen %d after word %d:\n%s\n%s", height, qi, wi+1, was, now)
				}
			}
		}
		if lines < 2 {
			tb.Fatal(height, "no screen with two lines of slots")
		}
	}
}

// In a short window the card scrolls; the next screen's starts from its top,
// not from where the last was left.
func TestCardStartsFromItsTop(tb *testing.T) {
	notes := func(scrolls bool) ui.Rect {
		m, tt := steadyPage(tb, 600)
		m.show(len(m.Questions)/2-1, false)
		m.Settled = true
		tt.Frame()
		card, ok := tt.Find(t().MemoryCardTitle)
		if !ok || card.H < 10 {
			tb.Fatal("no card", card)
		}
		if scrolls {
			was, _ := tt.Find(t().MemoryCardNotes)
			tt.Wheel(card.X+20, card.Y+40, 0, 400)
			tt.Advance(time.Second)
			tt.Frame()
			if now, _ := tt.Find(t().MemoryCardNotes); now.Y > was.Y-50 {
				tb.Fatal("the card did not scroll", was, now)
			}
		}
		m.show(len(m.Questions)-1, false)
		m.Settled = true
		tt.Frame()
		tt.Advance(time.Second)
		tt.Frame()
		r, _ := tt.Find(t().MemoryCardNotes)
		return r
	}
	if fresh, after := notes(false), notes(true); after != fresh {
		tb.Fatalf("the next screen's card is left scrolled: its notes at %v, from its top at %v", after, fresh)
	}
}
