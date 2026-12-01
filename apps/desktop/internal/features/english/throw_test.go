package english

import (
	"encoding/json"
	"errors"
	"image/png"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
	"heya/apps/desktop/internal/features"
	"heya/apps/desktop/internal/heyaapi"
)

const throwCircle = `{"me":{"key":"me","name":"example-user","named":true,"hidden":false,"throws":true},"peers":[{"key":"0123456789ab","name":"el","online":true,"active":true,"today":3,"streak":1},{"key":"bbbbbbbbbbbb","name":"测试号","online":false,"active":false,"today":0,"streak":0}],"prefs":{"notifyStarts":true},"ammo":2}`

// TestThrow: throwing posts the picked item at the key and takes the
// ammo heya says; consecutive throws succeed, and no ammo or refusal says so.
func TestThrow(t *testing.T) {
	f := serve("{}")
	ammo := 1
	f.answer = func(method, path string, body []byte) ([]byte, error) {
		if path == "/api/circle/throw" {
			if ammo == 0 {
				return []byte(`{"error":"no-ammo","ammo":0}`), &heyaapi.Error{Status: 409, Code: "no-ammo"}
			}
			ammo--
			return []byte(`{"ammo":` + string(rune('0'+ammo)) + `}`), nil
		}
		return []byte(throwCircle), nil
	}
	now := time.Date(2026, 11, 12, 10, 0, 0, 0, time.UTC)
	m := quiet(f, func() time.Time { return now })
	m.RefreshCircle()
	if n, ok := m.Ammo(); !ok || n != 2 || !m.canThrow() {
		t.Fatal(n, ok)
	}
	m.Throw("0123456789ab", "el", "tomato")
	var got map[string]any
	json.Unmarshal(posted(f, "/api/circle/throw")[0], &got)
	if got["to"] != "0123456789ab" || got["item"] != "tomato" || got["app"] != "english" {
		t.Fatal(got)
	}
	if n, _ := m.Ammo(); n != 0 || m.Throws.note != "已经扔过去，等 el 回来" {
		t.Fatal(n, m.Throws.note)
	}
	m.Throw("0123456789ab", "el", "egg")
	if len(posted(f, "/api/circle/throw")) != 1 || m.Throws.note != "每打对一题攒一个" {
		t.Fatal("no ammo should not send", m.Throws.note)
	}
	// A screen typed right: heya says one more; a whole sentence also offers 扔给 el？ (the one online).
	throwAnswer := f.answer
	f.answer = func(method, path string, body []byte) ([]byte, error) {
		if path == "/api/circle/earn" {
			return []byte(`{"ammo":1}`), nil
		}
		return throwAnswer(method, path, body)
	}
	m.earn()
	m.offerThrow()
	if n, _ := m.Ammo(); n != 1 || m.Throws.offerTo != "0123456789ab" || m.Throws.gainAt != now {
		t.Fatal(n, m.Throws.offerTo)
	}
	ammo = 1
	m.Throw("0123456789ab", "el", "egg")
	if len(posted(f, "/api/circle/throw")) != 2 || m.Throws.note != "已经扔过去，等 el 回来" {
		t.Fatal("consecutive throws must succeed", m.Throws.note)
	}
	one := 1
	m.Circle.Ammo = &one
	now = now.Add(3 * time.Second)
	f.answer = func(_, path string, _ []byte) ([]byte, error) {
		return nil, &heyaapi.Error{Status: 403, Code: "closed"}
	}
	m.Throw("0123456789ab", "el", "egg")
	if m.Throws.note != "对方现在不收" {
		t.Fatal(m.Throws.note)
	}
	f.answer = func(_, _ string, _ []byte) ([]byte, error) { return nil, errors.New("offline") }
	m.Throw("0123456789ab", "el", "egg")
	if m.Throws.note != "没扔出去，再试一次" {
		t.Fatal(m.Throws.note)
	}
}

// TestThrowHit: a frame shows over the window from its first frame, for the full debris lifetime;
// one that waited is a summary of who threw what; a click opens English.
func TestThrowHit(t *testing.T) {
	f := serve("{}")
	f.answer = func(_, _ string, _ []byte) ([]byte, error) { return []byte(throwCircle), nil }
	now := time.Date(2026, 11, 12, 10, 0, 0, 0, time.UTC)
	m := quiet(f, func() time.Time { return now })
	opened := 0
	m.fc.Open = func() { opened++ }
	m.RefreshCircle()
	p := &page{m: m}
	col := shotColors()
	tt := ui.NewTester(func(c *ui.Context) {
		ui.Column(c).Fill().Background(col.Ground).Children(func() {
			ui.Text(c, "Tasks")
		})
		p.Overlay(c, col)
	}, 900, 600)
	p.Event("circle-throw", []byte(`{"app":"english","late":false,"items":[{"id":"a1","from":{"key":"0123456789ab","name":"el"},"item":"egg","at":1}]}`))
	p.Event("circle-throw", []byte(`{"app":"other","items":[{"id":"x","from":{"key":"k","name":"x"},"item":"egg","at":1}]}`))
	tt.Frame()
	if !tt.HasText("el 扔了你一个鸡蛋") || !tt.HasText("扔回去") {
		t.Fatal(tt.Texts())
	}
	tt.Advance(700 * time.Millisecond)
	tt.Frame()
	tt.Frame()
	shot(t, tt, "english-throw-hit.png")
	tt.Advance(hitShown)
	tt.Frame()
	if tt.HasText("el 扔了你一个鸡蛋") {
		t.Fatal("still there after the effect lifetime")
	}
	p.Event("circle-throw", []byte(`{"app":"english","late":true,"items":[{"id":"b1","from":{"key":"0123456789ab","name":"el"},"item":"egg","at":1},{"id":"b2","from":{"key":"0123456789ab","name":"el"},"item":"egg","at":2},{"id":"b3","from":{"key":"0123456789ab","name":"el"},"item":"flower","at":3},{"id":"b4","from":{"key":"bbbbbbbbbbbb","name":"测试号"},"item":"leaf","at":4}]}`))
	tt.Frame()
	if !tt.HasText("你不在时 el 扔了你 2 个鸡蛋；el 送了你 1 朵花；测试号 扔了你 1 片菜叶") {
		t.Fatal(tt.Texts())
	}
	tt.Advance(700 * time.Millisecond)
	tt.Frame()
	tt.Frame()
	shot(t, tt, "english-throw-away.png")
	tt.ClickAt(240, 34) // the card, top centre, left of 扔回去
	tt.Frame()
	if opened != 1 || len(m.Throws.hits) != 0 {
		t.Fatal(opened, len(m.Throws.hits))
	}
	// Come while the window was not up (not drawn within 2 s): a summary, even one throw.
	p.Event("circle-throw", []byte(`{"app":"english","late":false,"items":[{"id":"c1","from":{"key":"0123456789ab","name":"el"},"item":"tomato","at":5}]}`))
	now = now.Add(3 * time.Second)
	tt.Frame()
	if !tt.HasText("你不在时 el 扔了你 1 个番茄") {
		t.Fatal(tt.Texts())
	}
	opened = 0
	tt.Advance(700 * time.Millisecond)
	tt.Frame()
	tt.Frame()
	tt.ClickAt(330, 34)
	tt.Frame()
	if opened != 1 || len(m.Throws.hits) != 0 {
		t.Fatal(opened, len(m.Throws.hits))
	}
}

// TestThrowCard: the 一起练 card with what to throw, how many are left, and 扔 on each row.
func TestThrowCard(t *testing.T) {
	f := serve("{}")
	f.answer = func(_, _ string, _ []byte) ([]byte, error) { return []byte(throwCircle), nil }
	m := quiet(f, nil)
	m.RefreshCircle()
	p := &page{m: m}
	col := shotColors()
	tt := ui.NewTester(func(c *ui.Context) {
		ui.Column(c).Fill().Padding(20).Background(col.Ground).Children(func() { p.circle(c, col) })
	}, 420, 300)
	tt.Frame()
	if !tt.HasText("还能扔 2 个") || !tt.HasText("扔什么") {
		t.Fatal(tt.Texts())
	}
	shot(t, tt, "english-throw-card.png")
	old := *m.Circle
	m.Circle.Ammo = nil
	tt.Frame()
	if tt.HasText("扔什么") {
		t.Fatal("an older heya shows no throwing")
	}
	*m.Circle = old
}

func shotColors() features.Colors {
	return features.Colors{Ground: ui.Hex("#FAF6F0"), Card: ui.Hex("#FFFDF9"), Card2: ui.Hex("#F3ECE3"), Line: ui.RGBA(0x6E, 0x50, 0x32, 0.13), ButtonLine: ui.RGBA(0x6E, 0x50, 0x32, 0.22), Ink: ui.Hex("#2B2420"), InkStrong: ui.Hex("#1F1A17"), Ink2: ui.Hex("#76695E"), Ink3: ui.Hex("#8A7C70"), Accent: ui.Hex("#BA4A2A"), Online: ui.Hex("#5F8A6A"), Amber: ui.Hex("#B07A2E")}
}

func shot(t *testing.T, tt *ui.Tester, name string) {
	dir := os.Getenv("HEYA_SHOT")
	if dir == "" {
		return
	}
	file, err := os.Create(filepath.Join(dir, name))
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	if err := png.Encode(file, tt.Image()); err != nil {
		t.Fatal(err)
	}
}

// TestEarnPerScreen: every screen typed right asks heya for
// one more — word, phrase and sentence alike — not a skipped one, not one
// typed again after ⌘←; the +1 shows at the top of the page for a moment.
func TestEarnPerScreen(t *testing.T) {
	ammo := 0
	f := &fake{answer: func(method, path string, _ []byte) ([]byte, error) {
		switch {
		case path == "/api/packs":
			return []byte(testCatalog), nil
		case path == "/api/circle/earn":
			ammo++
			return []byte(`{"ammo":` + strconv.Itoa(ammo) + `}`), nil
		case strings.HasPrefix(path, "/api/circle"):
			return []byte(throwCircle), nil
		case method == "POST":
			return []byte(`{"ok":true,"today":{"typed":1,"seconds":1,"streak":1}}`), nil
		}
		return []byte(batch), nil
	}}
	clock := time.Date(2026, 11, 12, 10, 0, 0, 0, time.UTC)
	m := quiet(f, func() time.Time { return clock })
	m.RefreshCircle()
	ammo = *m.Circle.Ammo
	m.Start(ModeWord)
	typeText(m, "check")
	if len(posted(f, "/api/circle/earn")) != 1 || *m.Circle.Ammo != 3 || m.Throws.gainAt != clock {
		t.Fatal(len(posted(f, "/api/circle/earn")), *m.Circle.Ammo)
	}
	p := &page{m: m}
	col := shotColors()
	tt := ui.NewTester(func(c *ui.Context) {
		ui.Column(c).Fill().Background(col.Ground).Children(func() { p.practice(c, col) })
	}, 700, 500)
	tt.Frame()
	if !tt.HasText("+1 · 还能扔 3 个") {
		t.Fatal(tt.Texts())
	}
	tt.Advance(300 * time.Millisecond)
	tt.Frame()
	shot(t, tt, "english-earn-gain.png")
	m.Back()
	typeText(m, "check")
	if len(posted(f, "/api/circle/earn")) != 1 {
		t.Fatal("typed again after going back")
	}
	m.Skip() // the phrase, skipped
	if len(posted(f, "/api/circle/earn")) != 1 {
		t.Fatal("skipped")
	}
	typeText(m, "please check it first")
	if len(posted(f, "/api/circle/earn")) != 2 || len(posted(f, "/api/typing")) != 1 {
		t.Fatal("the sentence", len(posted(f, "/api/circle/earn")))
	}
	clock = clock.Add(gainFor)
	tt.Frame()
	if tt.HasText("+1 · 还能扔 4 个") {
		t.Fatal("still there after it fades")
	}
}

// TestThrowReceiptExpiresAfterRefresh: repeated seen receipts must not
// restart the three-second note; the preview keeps its own seen state.
func TestThrowReceiptExpiresAfterRefresh(t *testing.T) {
	for _, item := range []string{"egg", "coffee"} {
		t.Run(item, func(t *testing.T) {
			f := serve("{}")
			var log []ThrowLog
			f.answer = func(_, path string, _ []byte) ([]byte, error) {
				if path == "/api/circle/throw" {
					return []byte(`{"ammo":1}`), nil
				}
				var view CircleView
				if err := json.Unmarshal([]byte(throwCircle), &view); err != nil {
					t.Fatal(err)
				}
				view.Log = log
				return json.Marshal(view)
			}
			now := time.Date(2026, 11, 17, 10, 0, 0, 0, time.UTC)
			m := quiet(f, func() time.Time { return now })
			m.RefreshCircle()
			m.Throw("0123456789ab", "el", item)
			row := ThrowLog{ID: "receipt", Dir: "out", Item: item, N: 1}
			row.Peer.Key = "0123456789ab"
			log = []ThrowLog{row}
			m.RefreshCircle()
			if m.Throws.preview.seen {
				t.Fatal("unseen receipt marked seen")
			}
			now = now.Add(time.Second)
			log[0].Seen = now.UnixMilli()
			m.RefreshCircle()
			seenAt := now
			if !m.Throws.preview.seen || m.Throws.note != receiptText("el", item, true) || !m.Throws.noteAt.Equal(seenAt) {
				t.Fatal("first seen receipt did not show its note")
			}
			p := &page{m: m}
			col := shotColors()
			tt := ui.NewTester(func(c *ui.Context) {
				ui.Column(c).Fill().Children(func() { p.throwBar(c, col) })
			}, 420, 300)
			tt.Frame()
			if !tt.HasText(m.Throws.note) {
				t.Fatal("receipt note missing before expiry", tt.Texts())
			}
			for range 4 {
				now = now.Add(time.Second)
				m.RefreshCircle()
			}
			tt.Frame()
			if tt.HasText(m.Throws.note) {
				t.Fatal("seen receipt note still displayed after repeated refreshes and three seconds")
			}
			if !m.Throws.noteAt.Equal(seenAt) {
				t.Fatal("repeated seen receipt restarted the note timer")
			}
		})
	}
}
