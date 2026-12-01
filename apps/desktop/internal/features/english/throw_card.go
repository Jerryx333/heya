package english

import (
	"github.com/egoist/mygo/ui"
	"heya/apps/desktop/internal/features"
	"strconv"
	"time"
)

// throwBar is the 一起练 card's line of what to throw and how many are left.
func (p *page) throwBar(c *ui.Context, col features.Colors) {
	m := p.m
	if !m.canThrow() {
		return
	}
	n, _ := m.Ammo()
	ui.Row(c).FillWidth().Gap(4).Padding(3, 0).AlignItems(ui.Center).Children(func() {
		ui.Text(c, tw().Pick).FontSize(12.5).TextColor(col.Ink2)
		for i, it := range ThrowItems {
			if i == 3 {
				ui.Box(c).Width(8).Shrink(0)
				ui.Text(c, tw().Give).FontSize(12).TextColor(col.Ink2)
			}
			b := ui.ButtonBase(c.Key("pick-"+it)).Drag(throwDrag(it)).Size(46, 46).Shrink(0).Radius(10).Border(1, col.ButtonLine).Label(tw().Items[it]).Tooltip(tw().Items[it])
			if it == m.throwItem() {
				b.Background(col.Card2).Border(1, col.Accent).Translate(0, -2)
			} else if b.Hovered() {
				b.Background(col.Card2)
			}
			b.Children(func() {
				ui.Row(c).Fill().AlignItems(ui.Center).Justify(ui.Center).Children(func() { itemIcon(c, it, 35) })
			})
			if b.Clicked() {
				s := m.Settings
				s.ThrowItem = it
				m.SetSettings(s)
			}
		}
	})
	ui.Row(c).FillWidth().Gap(6).AlignItems(ui.Center).Children(func() {
		for i := 0; i < 10; i++ {
			tone := col.Line
			if i < n {
				tone = col.Accent
			}
			ui.Box(c).Size(5, 9).Radius(2).Background(tone)
		}
		label := tw().Ammo(n)
		if n == 0 {
			label = tw().NoAmmo
		}
		ui.Text(c, label).FontSize(12).TextColor(col.Ink2)
		ui.Box(c).Grow(1)
		basket := tw().Basket
		if gift(m.throwItem()) {
			basket = tw().GiftBasket
		}
		multiple := len(m.Circle.Peers) >= 2
		disabled := n < 1 || m.Throws.sending
		if multiple {
			var picks []Pick
			value := basket
			for _, peer := range m.Circle.Peers {
				if peer.Key == m.Throws.selected {
					value = tw().BasketTo(peer.Name)
					if gift(m.throwItem()) {
						value = tw().GiftBasketTo(peer.Name)
					}
				}
				name := peer.Name
				if peer.Online {
					name = tw().OnlinePeer(name)
				}
				picks = append(picks, Pick{ID: peer.Key, Name: name})
			}
			target := menuChip(c, col, "basket", basket, value, true, disabled, "", m.Throws.selected, picks)
			// A click on the already marked recipient also sends a basket.
			if target != "" && !disabled {
				for _, peer := range m.Circle.Peers {
					if peer.Key == target {
						m.ThrowN(peer.Key, peer.Name, m.throwItem(), min(n, 10))
						break
					}
				}
			}
		} else if textLink(c, col, "basket", basket).Disabled(disabled).Clicked() && len(m.Circle.Peers) == 1 {
			peer := m.Circle.Peers[0]
			m.ThrowN(peer.Key, peer.Name, m.throwItem(), min(n, 10))
		}
	})
	if m.Throws.note != "" && m.now().Sub(m.Throws.noteAt) < noteFor {
		c.After(noteFor - m.now().Sub(m.Throws.noteAt))
		ui.Text(c, m.Throws.note).FontSize(12).TextColor(col.Accent)
	}
}

// throwButton is a companion row's 扔 with the picked thing on it.
func (p *page) throwButton(c *ui.Context, col features.Colors, peer CirclePeer) {
	m := p.m
	if !m.canThrow() {
		return
	}
	item := m.throwItem()
	verb := tw().Button
	if gift(item) {
		verb = tw().Give
	}
	b := ui.ButtonBase(c.Key("throw-"+peer.Key)).Size(60, 30).Radius(features.ControlRadius).Border(1, col.ButtonLine).
		Label(verb + " " + tw().Items[item] + " " + peer.Name)
	b.Tooltip(tw().Hold)
	if b.Hovered() {
		b.Background(col.Card2)
	}
	b.Children(func() {
		ui.Row(c).Fill().Gap(3).AlignItems(ui.Center).Justify(ui.Center).Children(func() { itemIcon(c, item, 18); ui.Text(c, verb).FontSize(12).TextColor(col.Ink) })
		if at, ok := m.Throws.hold[peer.Key]; ok {
			progress := float32(max(0, min(1, (c.Now().Sub(at).Seconds()-.3)/.6)))
			ui.Box(c).Absolute().Left(2).Bottom(1).Size(56*progress, 2).Background(col.Accent)
		}
	})
	if m.Throws.hold == nil {
		m.Throws.hold = map[string]time.Time{}
	}
	if b.Pressed() {
		if _, ok := m.Throws.hold[peer.Key]; !ok {
			m.Throws.hold[peer.Key] = c.Now()
		}
		c.After(16 * time.Millisecond)
	}
	if b.Clicked() {
		n := heldThrowCount(c.Now().Sub(m.Throws.hold[peer.Key]))
		if m.Throws.hold[peer.Key].IsZero() {
			n = 1
		}
		ammo, _ := m.Ammo()
		m.ThrowN(peer.Key, peer.Name, item, min(ammo, n))
	}
	if !b.Pressed() {
		delete(m.Throws.hold, peer.Key)
	}
}

// throwOffer is 扔给 X？ over the toolbar for a few seconds after a sentence.
func (p *page) throwOffer(c *ui.Context, col features.Colors) {
	m, th := p.m, &p.m.Throws
	if th.offerAt.IsZero() || m.now().Sub(th.offerAt) >= offerFor || !m.canThrow() {
		return
	}
	peer := m.peer(th.offerTo)
	if peer == nil {
		return
	}
	c.After(offerFor - m.now().Sub(th.offerAt))
	item := m.throwItem()
	ui.Row(c).FillWidth().Padding(6, 16).Gap(8).AlignItems(ui.Center).Children(func() {
		b := ui.ButtonBase(c.Key("offer")).Padding(4, 10).Radius(features.ControlRadius).Background(col.Card2).Border(1, col.Accent).
			Label(tw().Offer(peer.Name))
		b.Children(func() {
			ui.Row(c).Gap(6).AlignItems(ui.Center).Children(func() {
				itemIcon(c, item, 16)
				ui.Text(c, tw().Offer(peer.Name)).FontSize(12.5).TextColor(col.Ink).Unselectable()
			})
		})
		if b.Clicked() {
			m.Throw(peer.Key, peer.Name, item)
			p.focus = true
		}
	})
}

type throwDrag string

func heldThrowCount(held time.Duration) int {
	if held >= 900*time.Millisecond {
		return 3
	}
	return 1
}

type ThrowLog struct {
	ID, Dir, Item string
	Peer          struct{ Key, Name string }
	N             int
	At, Seen      int64
}
type throwPreview struct {
	prior                map[string]bool
	key, name, item, id  string
	n                    int
	at, drawn            time.Time
	away, accepted, seen bool
	fx                   *throwScene
}

func (m *Model) updateThrowReceipt() {
	p := m.Throws.preview
	if p == nil || m.Circle == nil {
		return
	}
	for _, row := range m.Circle.Log {
		if row.Dir == "out" && row.Peer.Key == p.key && row.Item == p.item && row.N == p.n && !p.prior[row.ID] {
			if p.id == "" {
				p.id = row.ID
			}
			if p.id == row.ID && row.Seen > 0 && !p.seen {
				p.seen = true
				m.throwNote(receiptText(p.name, p.item, true))
			}
			return
		}
	}
}
func giftIcons(c *ui.Context, gifts map[string]int, limit int, size float32) {
	for _, item := range []string{"flower", "coffee"} {
		for i := 0; i < min(gifts[item], limit); i++ {
			itemIcon(c, item, size)
		}
		limit -= min(gifts[item], limit)
	}
}
func (p *page) throwDetails(c *ui.Context, col features.Colors) {
	m := p.m
	if v := m.Throws.preview; v != nil {
		box := ui.Column(c.Key("throw-preview")).FillWidth().MinHeight(136).Padding(10).Gap(4).AlignItems(ui.Center).Radius(features.BoxRadius).Background(col.Card2).Clip()
		text := tw().Flying
		if v.drawn.IsZero() {
			v.drawn = c.Now()
		}
		age := c.Now().Sub(v.drawn).Seconds()
		if age > .62 {
			if v.away {
				text = tw().PreviewAway(v.name, tw().Many(v.item, v.n))
				if gift(v.item) {
					text = tw().GiftPreviewAway(v.name, tw().Many(v.item, v.n))
				}
			} else if gift(v.item) {
				text = tw().GiftPreviewHit(v.name, tw().Many(v.item, v.n))
			} else {
				text = tw().PreviewHit(v.name, tw().Many(v.item, v.n))
			}
		}
		if age > .62 && v.accepted && v.seen {
			text = receiptText(v.name, v.item, true)
		}
		box.Children(func() {
			face := ui.Row(c).FillWidth().Height(64).Shrink(0).AlignItems(ui.Center).Justify(ui.Center)
			face.Children(func() {
				ui.Row(c).Size(48, 48).Radius(24).Background(col.Card).AlignItems(ui.Center).Justify(ui.Center).Children(func() {
					ui.Text(c, initial(v.name)).FontSize(20).TextColor(col.Ink)
				})
			})
			if age < 8 {
				c.After(16 * time.Millisecond)
				face.DrawOver(func(pt *ui.Painter, r ui.Rect) {
					if v.fx == nil {
						v.fx = &throwScene{}
					}
					v.fx.draw(pt, r, hit{ID: "preview", Item: v.item, N: v.n}, pt.Now().Sub(v.drawn).Seconds(), c.Preferences().ReduceMotion)
					pt.AnimationFrame()
				})
			}
			ui.Text(c, v.name).FontSize(13).TextColor(col.InkStrong)
			// The animation is clipped to the face row, never to this text.
			ui.Text(c, text).FontSize(12).TextColor(col.Ink2)
		})
	}
	if m.Circle == nil || m.Circle.Me == nil {
		return
	}
	ui.Row(c).FillWidth().Gap(8).AlignItems(ui.Center).Children(func() {
		ui.Text(c, tw().Today).FontSize(13.5).FontWeight(600).TextColor(col.InkStrong).Grow(1)
		if textLink(c, col, "throw-history", tw().History).Clicked() {
			m.Throws.showLog = !m.Throws.showLog
			if m.Throws.showLog {
				m.RefreshCircle()
			}
		}
	})
	ui.Row(c).Gap(8).AlignItems(ui.Center).Children(func() {
		for _, item := range []string{"flower", "coffee"} {
			if n := m.Circle.Me.Gifts[item]; n > 0 {
				itemIcon(c, item, 22)
				ui.Text(c, tw().Many(item, n)).FontSize(12).TextColor(col.Ink)
			}
		}
	})
	if len(m.Circle.Me.Gifts) == 0 {
		ui.Text(c, tw().Empty).FontSize(12).TextColor(col.Ink3)
	}
	if !m.Throws.showLog {
		return
	}
	count := 0
	for _, row := range m.Circle.Log {
		if row.Dir != "in" {
			continue
		}
		count++
		if count > 20 {
			break
		}
		text := tw().Hit(row.Peer.Name, tw().Many(row.Item, max(1, row.N)))
		if gift(row.Item) {
			text = tw().GiftHit(row.Peer.Name, tw().Many(row.Item, max(1, row.N)))
		}
		ui.Row(c).FillWidth().Gap(6).AlignItems(ui.Center).Children(func() {
			itemIcon(c, row.Item, 18)
			ui.Text(c, text).FontSize(12).TextColor(col.Ink).Grow(1)
			ui.Text(c, time.UnixMilli(row.At).Local().Format("01-02 15:04")).FontSize(11).TextColor(col.Ink3)
		})
	}
	if count == 0 {
		ui.Text(c, tw().Empty).FontSize(12).TextColor(col.Ink3)
	}
}
func (p *page) throwBadge(c *ui.Context, col features.Colors) {
	th := &p.m.Throws
	if th.unread == 0 {
		return
	}
	b := ui.ButtonBase(c.Key("throw-badge")).Absolute().Right(18).Top(18).Size(46, 46).Radius(23).Background(col.Card).Border(1, col.ButtonLine).Label(tw().Records + " " + strconv.Itoa(th.unread))
	b.Children(func() {
		ui.Column(c).Fill().AlignItems(ui.Center).Justify(ui.Center).Children(func() {
			itemIcon(c, th.badgeItem, 23)
			ui.Text(c, strconv.Itoa(th.unread)).FontSize(11).TextColor(col.Accent)
		})
	})
	if b.Clicked() {
		th.unread = 0
		th.showLog = true
		th.recordsOpen = true
		p.settings = false
		p.buildOpen = false
		if p.m.fc.Open != nil {
			p.m.fc.Open()
		}
		p.m.RefreshCircle()
	}
}
