package english

import (
	"encoding/json"
	"strings"
	"time"

	"github.com/egoist/mygo/ui"
	"heya/apps/desktop/internal/features"
)

// 扔东西 (; heya docs/design/english-throw.md): each screen
// typed right (a word, a phrase, the sentence;) is one thing
// to throw, ten at most, counted by heya; a companion
// gets it on whichever page of Heya, hitting the whole window.

// ThrowItems is the Mac's one list of what can be thrown, in the picker's
// order; heya and the cloud say the same five.
var ThrowItems = []string{"egg", "leaf", "tomato", "flower", "coffee"}

const (
	hitShown = 8 * time.Second         // one coming in while the window is up
	offerFor = 6 * time.Second         // 扔给 X？ after a sentence
	gainFor  = 1500 * time.Millisecond // +1 at the top, after a screen typed right
	noteFor  = 3 * time.Second
)

type hit struct {
	played               bool
	ID, From, Name, Item string
	N                    int
	fx                   *throwScene
	came, shown          time.Time // came on this Mac; first drawn (zero: not yet)
	late                 bool      // waited while no Heya was open, or while this window was not up
}

// throws is the page's state of it, on the main thread.
type throws struct {
	present         func(*ui.Context) bool
	known           map[string]time.Time
	pendingSeen     map[string]bool
	ackBusy         bool
	seenUnsupported bool
	retryDelay      time.Duration
	connection      uint64
	retryAt         time.Time
	refreshAt       time.Time
	unread          int
	badgeItem       string

	hits        []hit
	sending     bool
	note        string
	noteAt      time.Time
	offerAt     time.Time
	offerTo     string // the key 扔给 X？ is for
	lastFrom    string // who last threw at me, for the offer
	lastFromT   time.Time
	preview     *throwPreview
	hold        map[string]time.Time
	selected    string
	showLog     bool
	recordsOpen bool
	gainAt      time.Time // the last +1
}

// Ammo is what can be thrown now, and whether heya counts it (an older heya does not).
func (m *Model) Ammo() (int, bool) {
	if m.Circle == nil || m.Circle.Ammo == nil {
		return 0, false
	}
	return *m.Circle.Ammo, true
}

// canThrow says the throw buttons show: heya counts ammo, I am named and seen.
func (m *Model) canThrow() bool {
	_, ok := m.Ammo()
	return ok && m.Circle.Me != nil && m.Circle.Me.Named && !m.Circle.Me.Hidden
}

func (m *Model) throwNote(s string) { m.Throws.note, m.Throws.noteAt = s, m.now() }

// Throw sends item at the companion with key; one request at a time.
func (m *Model) Throw(key, name, item string) { m.ThrowN(key, name, item, 1) }
func (m *Model) ThrowN(key, name, item string, count int) {
	th := &m.Throws
	n, ok := m.Ammo()
	if !ok || th.sending || !validItem(item) || (count < 1 || count > 10) {
		return
	}
	if n < count {
		m.throwNote(tw().NoAmmo)
		return
	}
	th.sending, th.offerAt = true, time.Time{}
	th.selected = key
	th.preview = &throwPreview{key: key, name: name, item: item, n: count, at: m.now(), away: m.peer(key) == nil || !m.peer(key).Online, fx: &throwScene{}}
	th.preview.prior = map[string]bool{}
	for _, row := range m.Circle.Log {
		th.preview.prior[row.ID] = true
	}
	fields := map[string]any{"app": "english", "to": key, "item": item}
	if count != 1 {
		fields["n"] = count
	}
	body, _ := json.Marshal(fields)
	m.fc.Run(func() {
		data, err := m.fc.Post(m.bg, "/api/circle/throw", body)
		m.fc.Update(func() {
			th.sending = false
			if err != nil {
				th.preview = nil
			}
			var got struct {
				Ammo *int `json:"ammo"`
			}
			_ = json.Unmarshal(data, &got)
			switch {
			case err == nil:
				m.throwNote(receiptText(name, item, false))
				th.preview.accepted = true
				th.refreshAt = m.now().Add(time.Second)
			case features.Status(err) == 409:
				if got.Ammo == nil {
					zero := 0
					got.Ammo = &zero
				}
				m.throwNote(tw().NoAmmo)
			case features.Status(err) == 403 || features.Status(err) == 404:
				m.throwNote(tw().Closed)
			default:
				m.throwNote(tw().Failed)
			}
			if got.Ammo != nil && m.Circle != nil {
				m.Circle.Ammo = got.Ammo
			}
		})
	})
}

// earn is one more for a screen typed right: heya counts it, and the
// count it answers is shown, with a light +1 at the top when it went up.
func (m *Model) earn() {
	if _, ok := m.Ammo(); !ok {
		return
	}
	m.fc.Run(func() {
		data, err := m.fc.Post(m.bg, "/api/circle/earn", []byte(`{"app":"english"}`))
		m.fc.Update(func() {
			var got struct {
				Ammo *int `json:"ammo"`
			}
			if err != nil || json.Unmarshal(data, &got) != nil || got.Ammo == nil || m.Circle == nil {
				return
			}
			if n, ok := m.Ammo(); !ok || *got.Ammo > n {
				m.Throws.gainAt = m.now()
			}
			m.Circle.Ammo = got.Ammo
		})
	})
}

// offerThrow is 扔给 X？ after a whole sentence: who threw at me in the last
// 10 minutes, else the first online.
func (m *Model) offerThrow() {
	if !m.canThrow() {
		return
	}
	th := &m.Throws
	th.offerTo = ""
	if th.lastFrom != "" && m.now().Sub(th.lastFromT) < 10*time.Minute && m.peer(th.lastFrom) != nil {
		th.offerTo = th.lastFrom
	} else {
		for _, p := range m.Circle.Peers {
			if p.Online {
				th.offerTo = p.Key
				break
			}
		}
	}
	if th.offerTo != "" {
		th.offerAt = m.now()
	}
}

// gainNote is the light +1 · 还能扔 N 个 at the top of the practice page, fading out.
func (p *page) gainNote(c *ui.Context, col features.Colors) {
	m, th := p.m, &p.m.Throws
	n, ok := m.Ammo()
	since := m.now().Sub(th.gainAt)
	if !ok || th.gainAt.IsZero() || since >= gainFor {
		return
	}
	c.After(gainFor - since)
	text := "+1 · " + tw().Ammo(n)
	row := ui.Row(c.Key("gain")).Padding(4, 12).Gap(6).AlignItems(ui.Center).Radius(features.ControlRadius).Background(col.Card).Border(1, col.Line).
		IgnoreInput(true).Label(text).Attach(ui.AnchorTop, ui.AnchorTop).Top(10)
	fade := row.Keyframes("gain-fade", []ui.Keyframe{{At: 0, Value: 1}, {At: 150 * time.Millisecond, Value: 0}, {At: gainFor - 400*time.Millisecond, Value: 0}, {At: gainFor, Value: 1, Ease: ui.EaseOut}},
		ui.KeyframeOptions{Run: uint64(th.gainAt.UnixNano())})
	row.AnimatePose(ui.Pose{Fade: fade}, ui.Animation{Duration: time.Millisecond})
	row.Children(func() {
		itemIcon(c, m.throwItem(), 14)
		ui.Text(c, text).FontSize(12).TextColor(col.Ink2).Unselectable()
	})
}

func (m *Model) peer(key string) *CirclePeer {
	if m.Circle == nil {
		return nil
	}
	for i := range m.Circle.Peers {
		if m.Circle.Peers[i].Key == key {
			return &m.Circle.Peers[i]
		}
	}
	return nil
}

func (m *Model) throwItem() string {
	for _, it := range ThrowItems {
		if it == m.Settings.ThrowItem {
			return it
		}
	}
	return ThrowItems[0]
}

// Event takes heya's circle-throw frame (features.Overlay): what was thrown at me.
func (p *page) Event(name string, data []byte) {
	if name == "connected" {
		th := &p.m.Throws
		th.connection++
		th.seenUnsupported, th.ackBusy = false, false
		th.retryDelay, th.retryAt = 0, time.Time{}
		p.m.RefreshCircle()
		return
	}
	if name == "circle-seen" {
		p.seenEvent(data)
		return
	}
	if name != "circle-throw" {
		return
	}
	var f struct {
		App   string `json:"app"`
		Late  bool   `json:"late"`
		Items []struct {
			ID   string `json:"id"`
			From struct {
				Key  string `json:"key"`
				Name string `json:"name"`
			} `json:"from"`
			Item string `json:"item"`
			N    int    `json:"n"`
		} `json:"items"`
	}
	if json.Unmarshal(data, &f) != nil || f.App != "english" {
		return
	}
	th, now := &p.m.Throws, p.m.now()
	if th.known == nil {
		th.known = map[string]time.Time{}
	}
	for id, at := range th.known {
		if now.Sub(at) > 25*time.Hour {
			delete(th.known, id)
		}
	}
	for _, it := range f.Items {
		if !validItem(it.Item) || it.ID == "" || it.From.Key == "" || (it.N < 0 || it.N > 10) {
			continue
		}
		if _, ok := th.known[it.ID]; ok {
			continue
		}
		th.known[it.ID] = now
		th.hits = append(th.hits, hit{N: max(1, it.N), ID: it.ID, From: it.From.Key, Name: it.From.Name, Item: it.Item, came: now, late: f.Late})
		th.lastFrom, th.lastFromT = it.From.Key, now
	}

}

func validItem(item string) bool {
	for _, it := range ThrowItems {
		if it == item {
			return true
		}
	}
	return false
}

// Overlay draws what was thrown at me over the whole window, from its first
// frame on screen: a hidden window draws none, so those wait and come as one
// summary when it is back. A click on the card opens English; 扔回去 throws
// the same thing back.
func (p *page) Overlay(c *ui.Context, col features.Colors) {
	m, th := p.m, &p.m.Throws
	p.throwBadge(c, col)
	if !th.refreshAt.IsZero() {
		if !m.now().Before(th.refreshAt) {
			th.refreshAt = time.Time{}
			m.RefreshCircle()
		} else {
			c.After(time.Second)
		}
	}
	if len(th.hits) == 0 && len(th.pendingSeen) == 0 {
		return
	}
	present := func(c *ui.Context) bool { return c.WindowActive() && !c.WindowHidden() }
	if m.fc.Present != nil {
		present = m.fc.Present
	}
	if th.present != nil {
		present = th.present
	}
	if !present(c) || (m.fc.WindowKey != nil && !m.fc.WindowKey()) {
		for i := range th.hits {
			if !th.hits[i].played {
				th.hits[i].late = true
				th.hits[i].shown = time.Time{}
				th.hits[i].fx = nil
			}
		}
		if len(th.hits) > 0 {
			c.After(time.Second)
		}
		return
	}
	now := c.Now()
	kept := th.hits[:0]
	for _, h := range th.hits {
		if h.shown.IsZero() {
			h.shown = now
			h.fx = &throwScene{}
			m.Sound.Hit("whoosh")
			if m.now().Sub(h.came) > 2*time.Second {
				h.late = true
			}
		}
		if h.fx != nil {
			for _, e := range h.fx.effects {
				if e.age >= 0 && !e.sounded {
					m.Sound.Hit(h.Item)
					e.sounded = true
				}
			}
		}
		if h.fx != nil && h.fx.landed && !h.played {
			h.played = true
			if th.pendingSeen == nil {
				th.pendingSeen = map[string]bool{}
			}
			if !th.seenUnsupported {
				th.pendingSeen[h.ID] = true
			}
			th.unread += max(1, h.N)
			th.refreshAt = m.now().Add(time.Second)
			th.badgeItem = h.Item
		}
		if !h.played && now.Sub(h.shown) >= hitShown {
			h.shown = now
			h.fx = &throwScene{}
		}
		if now.Sub(h.shown) < hitShown {
			kept = append(kept, h)
		}
	}
	th.hits = kept
	m.ackPlayed()
	if len(th.pendingSeen) > 0 {
		c.After(time.Second)
	}
	if len(kept) == 0 {
		return
	}
	c.After(16 * time.Millisecond)
	hits := append([]hit(nil), kept...)
	ui.Box(c.Key("hits")).Absolute().Left(0).Top(0).Right(0).Bottom(0).IgnoreInput(true).AccessHidden(true).Draw(func(pt *ui.Painter, r ui.Rect) {
		for _, h := range hits {
			h.fx.draw(pt, r, h, pt.Now().Sub(h.shown).Seconds(), c.Preferences().ReduceMotion)
		}
		pt.AnimationFrame()
	})
	last := kept[len(kept)-1]
	if now.Sub(last.shown) > 5*time.Second {
		return
	}
	total := 0
	late := false
	for _, h := range kept {
		total += max(1, h.N)
		late = late || h.late
	}
	text := tw().Hit(last.Name, oneOrMany(last.Item, max(1, last.N)))
	if gift(last.Item) {
		text = tw().GiftHit(last.Name, oneOrMany(last.Item, max(1, last.N)))
	}
	if total > 1 || late {
		text = summary(kept)
	}
	card := ui.ButtonBase(c.Key("hit-card")).Padding(10, 14).Radius(features.BoxRadius).Background(col.Card).Border(1, col.Line).Attach(ui.AnchorTop, ui.AnchorTop).Top(18).Label(text)
	card.Children(func() {
		ui.Row(c).Gap(10).AlignItems(ui.Center).Children(func() {
			itemIcon(c, last.Item, 22)
			ui.Text(c, text).FontSize(13.5).FontWeight(500).TextColor(col.InkStrong).MaxLines(3).MaxWidth(520)
			if n, ok := m.Ammo(); ok && n > 0 && m.canThrow() {
				if small(c, col, "hit-back", tw().Back).Clicked() {
					m.Throw(last.From, last.Name, last.Item)
				}
			}
		})
	})
	if card.Clicked() {
		unplayed := th.hits[:0]
		for _, h := range th.hits {
			if !h.played {
				unplayed = append(unplayed, h)
			}
		}
		th.hits = unplayed
		th.selected = last.From
		th.showLog = true
		if m.fc.Open != nil {
			m.fc.Open()
		}
		m.RefreshCircle()
	}
}

// summary is 你不在时 example-user 扔了你 3 个鸡蛋、1 朵花；el 扔了你 1 片菜叶: every sender, in the order they came.
func summary(hits []hit) string {
	type group struct {
		from string
		gift bool
	}
	type key struct {
		g    group
		item string
	}
	var order []group
	items := map[group][]string{}
	count := map[key]int{}
	names := map[string]string{}
	for _, h := range hits {
		g := group{h.From, gift(h.Item)}
		if _, ok := items[g]; !ok {
			order = append(order, g)
			items[g] = nil
		}
		k := key{g, h.Item}
		if count[k] == 0 {
			items[g] = append(items[g], h.Item)
		}
		count[k] += max(1, h.N)
		names[h.From] = h.Name
	}
	var parts []string
	for i, g := range order {
		var what []string
		for _, item := range items[g] {
			what = append(what, tw().Many(item, count[key{g, item}]))
		}
		say := tw().Also
		if i == 0 {
			say = tw().Away
		}
		if g.gift {
			say = tw().GiftAlso
			if i == 0 {
				say = tw().GiftAway
			}
		}
		parts = append(parts, say(names[g.from], strings.Join(what, tw().And)))
	}
	return strings.Join(parts, tw().Sep)
}

// small is a compact outlined button inside a card.
// ackPlayed only runs after the painter reached a landing. Failed local
// requests stay pending and are retried without replaying the animation.
func (m *Model) ackPlayed() {
	th := &m.Throws
	if th.seenUnsupported {
		clear(th.pendingSeen)
		return
	}
	if th.ackBusy || len(th.pendingSeen) == 0 || m.now().Before(th.retryAt) {
		return
	}
	ids := make([]string, 0, 50)
	for id := range th.pendingSeen {
		ids = append(ids, id)
		if len(ids) == 50 {
			break
		}
	}
	th.ackBusy = true
	connection := th.connection
	body, _ := json.Marshal(map[string]any{"app": "english", "ids": ids})
	m.fc.Run(func() {
		_, err := m.fc.Post(m.bg, "/api/circle/seen", body)
		m.fc.Update(func() {
			if connection != th.connection {
				return
			}
			th.ackBusy = false
			status := features.Status(err)
			if status >= 400 && status < 500 {
				th.seenUnsupported = true
				clear(th.pendingSeen)
				th.retryAt, th.retryDelay = time.Time{}, 0
				return
			}
			if err != nil {
				th.retryDelay = min(60*time.Second, max(3*time.Second, th.retryDelay*2))
				th.retryAt = m.now().Add(th.retryDelay)
				return
			}
			th.retryAt, th.retryDelay = time.Time{}, 0
			for _, id := range ids {
				delete(th.pendingSeen, id)
			}
		})
	})
}
func (p *page) seenEvent(data []byte) {
	var frame struct {
		App   string
		Items []struct {
			ID, Item string
			N        int
			Seen     int64
			To       struct{ Key, Name string }
		}
	}
	if json.Unmarshal(data, &frame) != nil || frame.App != "english" {
		return
	}
	for _, it := range frame.Items {
		v := p.m.Throws.preview
		if v == nil || it.Seen <= 0 {
			continue
		}
		if v.id != "" && v.id == it.ID {
			v.seen = true
			p.m.throwNote(receiptText(it.To.Name, it.Item, true))
		}
	}
	p.m.RefreshCircle()
}
