package english

import (
	"encoding/json"
	"errors"
	"fmt"
	"github.com/egoist/mygo/ui"
	"testing"
	"time"
)

func throwFrame(id, item string, n int) []byte {
	b, _ := json.Marshal(map[string]any{"app": "english", "items": []any{map[string]any{"id": id, "item": item, "n": n, "at": 1, "from": map[string]string{"key": "0123456789ab", "name": "el"}}}})
	return b
}
func TestThrowV2Playback(t *testing.T) {
	f := serve("{}")
	fail := true
	f.answer = func(_, path string, _ []byte) ([]byte, error) {
		if path == "/api/circle/seen" && fail {
			return nil, errors.New("offline")
		}
		return []byte(throwCircle), nil
	}
	now := time.Date(2026, 11, 13, 0, 0, 0, 0, time.UTC)
	m := quiet(f, func() time.Time { return now })
	m.RefreshCircle()
	p := &page{m: m}
	opened := 0
	m.fc.Open = func() { opened++ }
	here := false
	m.Throws.present = func(*ui.Context) bool { return here }
	tt := ui.NewTester(func(c *ui.Context) { ui.Column(c).Fill().Background(shotColors().Ground); p.Overlay(c, shotColors()) }, 900, 600)
	frame := throwFrame("aaaaaaaaaaaaaaaa", "egg", 7)
	p.Event("circle-throw", frame)
	p.Event("circle-throw", frame)
	tt.Frame()
	tt.Advance(5 * time.Second)
	tt.Frame()
	if len(posted(f, "/api/circle/seen")) != 0 || len(m.Throws.hits) != 1 || !m.Throws.hits[0].shown.IsZero() {
		t.Fatal("played while away or duplicated")
	}
	here = true
	tt.Frame()
	if !tt.HasText("你不在时 el 扔了你 7 个鸡蛋") || len(posted(f, "/api/circle/seen")) != 0 {
		t.Fatal(tt.Texts())
	}
	tt.Advance(2 * time.Second)
	tt.Frame()
	tt.Frame()
	if len(posted(f, "/api/circle/seen")) != 1 || m.Throws.unread != 7 {
		t.Fatal("landing must acknowledge once and count every item", m.Throws.unread)
	}
	fail = false
	now = now.Add(3 * time.Second)
	tt.Frame()
	if len(posted(f, "/api/circle/seen")) != 2 || len(m.Throws.pendingSeen) != 0 {
		t.Fatal("retry not retained")
	}
	tt.Advance(8 * time.Second)
	tt.Frame()
	tt.Frame()
	if err := tt.Click("记录 7"); err != nil {
		t.Fatal(err)
	}
	tt.Frame()
	if m.Throws.unread != 0 || !m.Throws.recordsOpen || opened != 1 {
		t.Fatal("badge must open records and clear")
	}
	p.Event("circle-throw", frame)
	tt.Frame()
	if len(m.Throws.hits) != 0 {
		t.Fatal("replay after played")
	}
}
func TestThrowV2CountsAndHold(t *testing.T) {
	f := serve("{}")
	ammo := 2
	f.answer = func(_, path string, body []byte) ([]byte, error) {
		if path == "/api/circle/throw" {
			var q struct{ N int }
			json.Unmarshal(body, &q)
			ammo -= max(1, q.N)
			return []byte(fmt.Sprintf(`{"ammo":%d}`, ammo)), nil
		}
		return []byte(throwCircle), nil
	}
	now := time.Now()
	m := quiet(f, func() time.Time { return now })
	m.RefreshCircle()
	m.Circle.Ammo = &ammo
	p := &page{m: m}
	if heldThrowCount(899*time.Millisecond) != 1 || heldThrowCount(900*time.Millisecond) != 3 {
		t.Fatal("hold threshold")
	}
	tt := ui.NewTester(func(c *ui.Context) {
		ui.Row(c).Padding(20).Children(func() { p.throwButton(c, shotColors(), m.Circle.Peers[0]) })
	}, 240, 100)
	tt.Frame()
	r, ok := tt.Find("扔 鸡蛋 el")
	if !ok {
		t.Fatal(tt.Texts())
	}
	x, y := r.X+r.W/2, r.Y+r.H/2
	tt.Press(x, y)
	tt.Frame()
	tt.Advance(900 * time.Millisecond)
	tt.Frame()
	tt.Release(x, y)
	tt.Frame()
	if ammo != 0 || len(posted(f, "/api/circle/throw")) != 1 {
		t.Fatal("long press must send remaining two once", ammo)
	}
	var held struct{ N int }
	json.Unmarshal(posted(f, "/api/circle/throw")[0], &held)
	if held.N != 2 {
		t.Fatal(held)
	}
	m.ThrowN("0123456789ab", "el", "egg", 10)
	if len(posted(f, "/api/circle/throw")) != 1 || ammo != 0 {
		t.Fatal("basket below ten")
	}
	ammo = 4
	m.Circle.Ammo = &ammo
	m.Circle.Peers = m.Circle.Peers[:1]
	basket := ui.NewTester(func(c *ui.Context) {
		ui.Column(c).Fill().Children(func() { p.throwBar(c, shotColors()) })
	}, 500, 160)
	basket.Frame()
	if err := basket.Click("扔一筐"); err != nil {
		t.Fatal(basket.Texts())
	}
	basket.Frame()
	if ammo != 0 || len(posted(f, "/api/circle/throw")) != 2 {
		t.Fatal("partial basket")
	}
	var sent struct {
		To string
		N  int
	}
	json.Unmarshal(posted(f, "/api/circle/throw")[1], &sent)
	if sent.N != 4 || sent.To != "0123456789ab" {
		t.Fatal(sent)
	}
}

func TestThrowV2BasketTargets(t *testing.T) {
	for _, lang := range []string{"zh", "en"} {
		t.Run(lang, func(t *testing.T) {
			if lang == "en" {
				englishLocale(t)
			}
			for _, item := range []string{"egg", "flower"} {
				for _, ammo := range []int{0, 1, 4, 10, 12} {
					t.Run(fmt.Sprintf("%s/%d", item, ammo), func(t *testing.T) {
						f := serve("{}")
						f.answer = func(_, path string, _ []byte) ([]byte, error) {
							if path == "/api/circle/throw" {
								return []byte(`{"ammo":0}`), nil
							}
							return []byte(throwCircle), nil
						}
						m := quiet(f, nil)
						m.RefreshCircle()
						m.Circle.Ammo = &ammo
						m.Settings.ThrowItem = item
						m.Throws.selected = m.Circle.Peers[0].Key
						p := &page{m: m}
						tt := ui.NewTester(func(c *ui.Context) {
							ui.Column(c).Fill().Padding(20).Children(func() { p.throwBar(c, shotColors()) })
						}, 560, 300)
						tt.Frame()
						label := "扔一筐"
						if item == "flower" {
							label = "送一筐"
						}
						first := "el · 在线"
						if lang == "en" {
							label, first = "Throw a basket", "el · Online"
							if item == "flower" {
								label = "Give a basket"
							}
						}
						if err := tt.Click(label); err != nil {
							t.Fatal(err)
						}
						tt.Frame()
						if len(posted(f, "/api/circle/throw")) != 0 {
							t.Fatal("opening the menu sent a basket")
						}
						if ammo == 0 {
							if tt.HasText(first) || tt.HasText("测试号") {
								t.Fatal("empty basket opened a menu")
							}
							return
						}
						if !tt.HasText(first) || !tt.HasText("测试号") {
							t.Fatal("missing companions or online label", tt.Texts())
						}
						if err := tt.Click("测试号"); err != nil {
							t.Fatal(err)
						}
						tt.Frame()
						posts := posted(f, "/api/circle/throw")
						if len(posts) != 1 {
							t.Fatal("must send exactly one request", len(posts))
						}
						var sent struct {
							To, Item string
							N        int
						}
						if err := json.Unmarshal(posts[0], &sent); err != nil {
							t.Fatal(err)
						}
						if sent.To != "bbbbbbbbbbbb" || sent.Item != item || max(1, sent.N) != min(ammo, 10) {
							t.Fatal("wrong basket recipient, item or count", sent)
						}
						if m.Throws.selected != sent.To || m.Throws.preview.name != "测试号" {
							t.Fatal("recipient not remembered")
						}
					})
				}
			}
		})
	}
}

func TestEnglishBasketMenuRepeatsSelectedRecipient(t *testing.T) {
	f := serve("{}")
	f.answer = func(_, path string, _ []byte) ([]byte, error) {
		if path == "/api/circle/throw" {
			return []byte(`{"ammo":0}`), nil
		}
		return []byte(throwCircle), nil
	}
	m := quiet(f, nil)
	m.RefreshCircle()
	m.Throws.selected = m.Circle.Peers[0].Key
	p := &page{m: m}
	tt := ui.NewTester(func(c *ui.Context) {
		ui.Column(c).Fill().Children(func() { p.throwBar(c, shotColors()) })
	}, 420, 300)
	tt.Frame()
	clickEnglish(t, tt, tw().Basket)
	name := tw().OnlinePeer(m.Circle.Peers[0].Name)
	option, ok := tt.AccessByRole(ui.RoleMenuItemRadio, name)
	if !ok || !option.Checked || len(posted(f, "/api/circle/throw")) != 0 {
		t.Fatal(option, f.calls)
	}
	clickEnglish(t, tt, name)
	posts := posted(f, "/api/circle/throw")
	var got struct {
		To string
		N  int
	}
	if len(posts) != 1 || json.Unmarshal(posts[0], &got) != nil || got.To != m.Circle.Peers[0].Key || got.N != 2 {
		t.Fatalf("wrong basket request: %q", posts)
	}
}

func TestThrowV2BasketUnavailable(t *testing.T) {
	for _, peers := range []int{1, 2} {
		for _, item := range []string{"egg", "flower"} {
			for _, reason := range []string{"empty", "sending"} {
				t.Run(fmt.Sprintf("%d/%s/%s", peers, item, reason), func(t *testing.T) {
					f := serve("{}")
					f.answer = func(_, _ string, _ []byte) ([]byte, error) { return []byte(throwCircle), nil }
					m := quiet(f, nil)
					m.RefreshCircle()
					m.Circle.Peers = m.Circle.Peers[:peers]
					m.Settings.ThrowItem = item
					ammo := 4
					if reason == "empty" {
						ammo = 0
					}
					m.Circle.Ammo = &ammo
					m.Throws.sending = reason == "sending"
					p := &page{m: m}
					tt := ui.NewTester(func(c *ui.Context) {
						ui.Column(c).Fill().Children(func() { p.throwBar(c, shotColors()) })
					}, 560, 300)
					tt.Frame()
					label := tw().Basket
					if item == "flower" {
						label = tw().GiftBasket
					}
					if err := tt.Click(label); err != nil {
						t.Fatal(err)
					}
					tt.Frame()
					if len(posted(f, "/api/circle/throw")) != 0 || tt.HasText("测试号") {
						t.Fatal("disabled basket sent or opened its menu")
					}
				})
			}
		}
	}
}
func TestThrowV2ReceiptAndSummary(t *testing.T) {
	f := serve("{}")
	f.answer = func(_, path string, _ []byte) ([]byte, error) {
		if path == "/api/circle/throw" {
			return []byte(`{"ammo":1}`), nil
		}
		return []byte(throwCircle), nil
	}
	m := quiet(f, nil)
	m.RefreshCircle()
	m.Throw("0123456789ab", "el", "coffee")
	if m.Throws.preview.seen || m.Throws.note != tw().GiftWait("el") {
		t.Fatal("success is not seen")
	}
	row := ThrowLog{ID: "bbbbbbbbbbbbbbbb", Dir: "out", Item: "coffee", N: 1, At: m.Throws.preview.at.UnixMilli(), Seen: 123}
	row.Peer.Key = "0123456789ab"
	row.Peer.Name = "el"
	m.Circle.Log = []ThrowLog{row}
	m.updateThrowReceipt()
	if !m.Throws.preview.seen || m.Throws.note != tw().GiftSeen("el") {
		t.Fatal("missing receipt")
	}
	s := summary([]hit{{From: "a", Name: "el", Item: "egg", N: 3}, {From: "a", Name: "el", Item: "coffee", N: 10}})
	if s != "你不在时 el 扔了你 3 个鸡蛋；el 送了你 10 杯咖啡" {
		t.Fatal(s)
	}
}
func TestThrowV2Effects(t *testing.T) {
	for _, item := range ThrowItems {
		t.Run(item, func(t *testing.T) {
			fx := &throwScene{}
			age := 0.0
			h := hit{ID: "effects", Item: item, N: 1}
			tt := ui.NewTester(func(c *ui.Context) {
				ui.Box(c).Fill().Draw(func(pt *ui.Painter, r ui.Rect) { fx.draw(pt, r, h, age, false) })
			}, 900, 600)
			for _, at := range []float64{0, .3, .7, 1.5, 3, 5, 7} {
				age = at
				tt.Frame()
				if tt.Image().Bounds().Dx() != 900 {
					t.Fatal("render")
				}
			}
			if !fx.landed {
				t.Fatal("no landing")
			}
			if item == "coffee" || item == "leaf" {
				found := false
				for _, p := range fx.effects[0].parts {
					found = found || p.rest
				}
				if !found {
					t.Fatal("no floor")
				}
			}
		})
	}
	if throwScale(430, 900) != 1 || throwScale(1000, 1800) != 2.2 {
		t.Fatal("short-side scale")
	}
}

// TestThrowV2Shots uses mygo's windowless software painter, never a real window.
func TestThrowV2Shots(t *testing.T) {
	col := shotColors()
	for _, item := range append(append([]string{}, ThrowItems...), "basket") {
		item := item
		fx := &throwScene{}
		n := 1
		name := item
		if item == "basket" {
			item = "tomato"
			n = 10
		}
		tt := ui.NewTester(func(c *ui.Context) {
			ui.Column(c).Fill().Padding(24).Background(col.Ground).Children(func() { ui.Text(c, "Heya").FontSize(24).TextColor(col.Ink) })
			ui.Box(c).Absolute().Left(0).Right(0).Top(0).Bottom(0).Draw(func(pt *ui.Painter, r ui.Rect) { fx.draw(pt, r, hit{ID: name, Item: item, N: n}, 1.65, false) })
		}, 1100, 720)
		tt.Frame()
		shot(t, tt, name+".png")
	}
	for _, dark := range []bool{false, true} {
		col := col
		suffix := "light"
		if dark {
			suffix = "dark"
			col.Ground = ui.Hex("#1a1512")
			col.Card = ui.Hex("#231d19")
			col.Card2 = ui.Hex("#2c2520")
			col.Ink = ui.Hex("#c4baaf")
			col.InkStrong = col.Ink
			col.Ink2 = ui.Hex("#978a7d")
			col.Ink3 = ui.Hex("#85776b")
			col.Accent = ui.Hex("#b07462")
			col.Line = ui.Hex("#433c35")
			col.ButtonLine = col.Line
		}
		f := serve("{}")
		f.answer = func(_, _ string, _ []byte) ([]byte, error) { return []byte(throwCircle), nil }
		m := quiet(f, nil)
		m.RefreshCircle()
		p := &page{m: m}
		ammo := 10
		m.Circle.Ammo = &ammo
		m.Circle.Me.Gifts = map[string]int{"flower": 2, "coffee": 1}
		m.Circle.Peers[0].Gifts = map[string]int{"coffee": 2}
		m.Throws.showLog = true
		row := ThrowLog{Dir: "in", Item: "coffee", N: 3, At: 1794500000000}
		row.Peer.Name = "el"
		m.Circle.Log = []ThrowLog{row}
		m.Throws.preview = &throwPreview{name: "el", item: "tomato", n: 3, accepted: true, away: true, fx: &throwScene{}}
		tt := ui.NewTester(func(c *ui.Context) {
			ui.Column(c).Fill().Padding(20).Background(col.Ground).Children(func() { p.circle(c, col) })
		}, 560, 720)
		tt.Frame()
		tt.Advance(time.Second)
		tt.Frame()
		shot(t, tt, "card-"+suffix+".png")
		if !dark {
			shot(t, tt, "away.png")
		}
		m.Throws.selected = m.Circle.Peers[1].Key
		tt.Frame()
		if err := tt.Click(tw().Basket); err != nil {
			t.Fatal(err)
		}
		tt.Frame()
		shot(t, tt, "basket-menu-"+suffix+".png")
	}
	f := serve("{}")
	m := quiet(f, nil)
	m.Throws.unread = 13
	m.Throws.badgeItem = "coffee"
	p := &page{m: m}
	tt := ui.NewTester(func(c *ui.Context) { ui.Column(c).Fill().Background(col.Ground); p.throwBadge(c, col) }, 900, 600)
	tt.Frame()
	shot(t, tt, "badge.png")
}
