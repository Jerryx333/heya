package kit

import (
	"math"
	"time"

	"github.com/egoist/mygo/ui"
)

// ChipMenu is the short menu a chip or an option row opens under itself.
func ChipMenu(c *ui.Context, anchor ui.Element, open *bool, items func()) {
	p := Colors(c.Theme().Dark)
	ui.PopoverBase(c, anchor, open, func(panel ui.Element) {
		panel.Margin(6, 0, 0, 0).Padding(5).Radius(RadiusBox).Background(p.Card).Border(1, p.Line).
			Shadow(0, 8, 24, 0, ShadowColor(p, 0.16)).MinWidth(220)
		keepOffColumn(c, anchor, panel)
		ui.Column(c).Children(items)
	})
}

// menuFloor is where the window's left column ends (the main window's
// tasks), 0 with none: a menu too wide for the room right of its chip moves
// left only so far, never over the column ( 细节普查: the model menu
// lay over it). Each window sets it as it draws.
var menuFloor float32

// SetMenuFloor records the left column's edge for menus drawn in this window.
func SetMenuFloor(width float32) { menuFloor = width }

// keepOffColumn places a panel wider than the room right of its anchor:
// moved left just enough to end inside the window, its left edge kept right
// of menuFloor while the room there holds it (else the window wins: a menu
// cut off at the right is worse than one over the column); else as
// PopoverBase puts it.
func keepOffColumn(c *ui.Context, anchor, panel ui.Element) {
	width, _ := c.Size()
	at, size := anchor.LayoutBounds(), panel.LayoutBounds()
	const edge = 12
	if menuFloor == 0 || size.W == 0 || at.X+size.W <= width-edge {
		return
	}
	left := max(width-edge-size.W, menuFloor+edge)
	left = max(min(left, width-edge-size.W), 0)
	// Hung from the anchor's right end, then moved by Left: the move comes
	// after mygo fits the panel (the other way along the anchor where that
	// overflows less, then into the window), so it is taken from where the
	// fitting leaves it (: a narrow anchor flipped it first).
	panel.AttachTo(anchor, ui.AnchorBottomRight, ui.AnchorTopRight).Left(left - fittedLeft(at, size.W, width))
}

// fittedLeft is where mygo's AttachTo puts a panel w wide hung from the
// right end of at (AnchorBottomRight to AnchorTopRight, no side margins,
// as ChipMenu's panel is: its alongTarget with at = self = 1 and off = 0): there, or from its left end when
// that overflows the window less, then, still over, moved into the window,
// 4 from its edges (mygo's windowMargin).
func fittedLeft(at ui.Rect, w, window float32) float32 {
	const margin = 4
	over := func(x float32) float32 { return max(0, margin-x) + max(0, x+w-(window-margin)) }
	x := at.X + at.W - w
	if over(x) > 0 {
		if alt := at.X; over(alt) < over(x) {
			x = alt
		}
	}
	if over(x) > 0 {
		x = max(margin, min(x, window-margin-w))
	}
	return x
}

// Heya draws its context menus itself, on mygo's ContextMenuBase, which
// keeps the keys, the focus and what assistive technology sees (// 2026-11-03「这个右键要跟我们的设计风格」). How they look and move follows
// the system's menus as the well made ones on GitHub do (// 「完全没有ios的体验」「先学习一下github优秀的UI UX」):
//
//   - the sizes of macOS's: rows about 22 high in 13 points, 5 in from the
//     panel, items rounded 5 and the panel 10 so the corners nest, a
//     hairline separator with room around it (macos_ui's measures);
//   - the item under the pointer or the keys on a soft fill, its text as
//     it was, and none once the pointer leaves the items (Radix);
//   - a choice blinks before it acts, as the system's and Zed's do, and the
//     menu fades out after it; it fades in as it opens;
//   - the secondary button held from the press opening the menu chooses the
//     item it lets go on (macOS, Radix).
//
// Less motion asked for (Preferences.ReduceMotion), nothing fades or blinks.
const (
	menuFadeIn  = 110 * time.Millisecond
	MenuBlink   = 90 * time.Millisecond // the choice shown before it acts
	MenuFadeOut = 130 * time.Millisecond
)

// Menu is a context menu being built: Item and Separator add to it.
type Menu struct {
	c     *ui.Context
	parts ui.MenuParts
	st    *menuState
	p     Palette
	now   time.Time
	// over is set while the pointer is over an item; index counts the
	// items built, hi is the one mygo highlights.
	over      bool
	index, hi int
	// at is the pointer in the window; release is set in the frame the
	// held secondary button went up away from where the menu opened.
	at      [2]float32
	release bool
}

// menuState is what a menu keeps between frames, on its trigger.
type menuState struct {
	open, wasOpen bool
	afterClose    func()
	openedAt      time.Time
	// chosen is the index of the item chosen, -1 for none, at chosenAt;
	// it acts once MenuBlink is past (acted), then the menu fades out.
	chosen   int
	chosenAt time.Time
	acted    bool
	// held is set from the press opening the menu until a button goes up
	// over it, which up tells, where in the window (upAt); from is where
	// the pointer was as it opened.
	held, up   bool
	from, upAt [2]float32
	// keys is set while the keys, not the pointer, moved the highlight:
	// lastHi is the item highlighted last frame, pointer where the pointer
	// was.
	keys    bool
	lastHi  int
	pointer [2]float32
}

// MenuOn gives e the context menu build fills.
func MenuOn(c *ui.Context, e ui.Element, build func(m *Menu)) ui.Element {
	st := ui.Local(e, menuStateKey{}, func() *menuState { return &menuState{chosen: -1, lastHi: -1} })
	if st == nil || *st == nil {
		return e
	}
	s := *st
	parts := ui.ContextMenuBase(c, e, &s.open)
	now := c.Now()
	px, py, _ := e.PointerPosition()
	if s.open && !s.wasOpen {
		s.openedAt, s.chosen, s.acted, s.keys, s.lastHi = now, -1, false, false, -1
		box := e.Bounds()
		s.held, s.up = true, false
		s.from, s.pointer = [2]float32{box.X + px, box.Y + py}, [2]float32{px, py}
	}
	s.wasOpen = s.open
	if !s.open {
		if s.afterClose != nil {
			fn := s.afterClose
			s.afterClose = nil
			fn()
			c.After(0)
		}
		return e
	}
	// The secondary button let go over the menu, away from where it
	// opened: the item there is chosen.
	release := s.held && s.up && math.Hypot(float64(s.upAt[0]-s.from[0]), float64(s.upAt[1]-s.from[1])) > 4
	if s.up {
		s.held, s.up = false, false
	}
	box := e.Bounds()
	moved := [2]float32{px, py} != s.pointer
	s.pointer = [2]float32{px, py}
	if moved {
		s.keys = false
	}
	reduce := c.Preferences().ReduceMotion
	p := Colors(c.Theme().Dark)
	m := &Menu{c: c, parts: parts, st: s, p: p, now: now, hi: -1,
		at: [2]float32{box.X + px, box.Y + py}, release: release}
	if release {
		m.at = s.upAt
	}
	parts.Popup(func(panel ui.Element) {
		panel.MinWidth(150).Padding(5).Radius(RadiusBox).Background(p.Card).Border(1, p.Line).
			Shadow(0, 8, 24, 0, ShadowColor(p, 0.16))
		opacity := float32(1)
		switch {
		case reduce:
		case s.chosen >= 0 && s.acted:
			opacity = 1 - fade(now.Sub(s.chosenAt)-MenuBlink, MenuFadeOut)
		default:
			opacity = fade(now.Sub(s.openedAt), menuFadeIn)
		}
		if opacity < 1 {
			c.After(time.Millisecond * 16)
		}
		panel.Opacity(opacity)
		if s.held {
			b := panel.Bounds() // where it was laid out, which it stays at
			panel.ObserveInput(func(ev ui.InputEvent) {
				if ev.Kind == ui.InputPointerUp {
					s.up, s.upAt = ev.Button == 1, [2]float32{b.X + ev.X, b.Y + ev.Y}
					if ev.Button != 1 {
						s.held = false
					}
				}
			})
		}
		build(m)
	})
	if m.hi != s.lastHi {
		// The highlight moved with the pointer still: the keys moved it.
		s.keys = !moved && m.hi >= 0 && !m.over
		s.lastHi = m.hi
	}
	if s.chosen >= 0 && s.acted && (reduce || now.Sub(s.chosenAt) >= MenuBlink+MenuFadeOut) {
		s.open, s.wasOpen = false, false
		if s.afterClose != nil {
			fn := s.afterClose
			s.afterClose = nil
			fn()
		}
		c.After(0)
	}
	return e
}

type menuStateKey struct{}

// fade is how far along d the time t is, from 0 to 1, easing out.
func fade(t, d time.Duration) float32 {
	if t <= 0 {
		return 0
	}
	if t >= d {
		return 1
	}
	x := float64(t) / float64(d)
	return float32(1 - math.Pow(1-x, 3))
}

// MenuItem is an item being added: Disabled, then Chosen.
type MenuItem struct {
	m        *Menu
	label    string
	disabled bool
}

// Item adds an item labeled label; Chosen builds it.
func (m *Menu) Item(label string) *MenuItem { return &MenuItem{m: m, label: label} }

// Disabled shows the item in muted ink, out of the way of the keys and of
// the pointer.
func (it *MenuItem) Disabled(off bool) *MenuItem {
	it.disabled = off
	return it
}

// Chosen builds the item and reports, once, that it was chosen: after it
// blinked, as the menu begins to fade out.
func (it *MenuItem) Chosen() bool {
	m, s, p := it.m, it.m.st, it.m.p
	c := m.c
	index := m.index
	m.index++
	if it.disabled {
		ui.Row(c).Padding(3, 9).Label(it.label).Children(func() {
			ui.Text(c, it.label).FontSize(FontBody).TextColor(p.Ink3).SingleLine()
		})
		return false
	}
	row := m.parts.Item().KeepOpen().Label(it.label).Padding(3, 9).Radius(5).AlignItems(ui.Center)
	// Held down, the button presses the trigger, and the items it moves
	// over are not hovered: where the pointer is tells.
	under := false
	if s.held || m.release {
		r := row.Bounds()
		under = m.at[0] >= r.X && m.at[0] < r.X+r.W && m.at[1] >= r.Y && m.at[1] < r.Y+r.H
	}
	hovered := row.Hovered() || under
	if hovered {
		m.over = true
	}
	if row.Highlighted() {
		m.hi = index
	}
	reduce := c.Preferences().ReduceMotion
	switch {
	case s.chosen >= 0:
		// Blinking: off for the first half, on for the second.
		if s.chosen == index && (reduce || c.Now().Sub(s.chosenAt) >= MenuBlink/2) {
			row.Background(p.Pressed)
		}
	case row.Highlighted() && (hovered || s.keys):
		row.Background(p.Hover)
	}
	row.Children(func() {
		ui.Text(c, it.label).FontSize(FontBody).TextColor(p.Ink).SingleLine()
	})
	if s.chosen < 0 && (row.Clicked() || m.release && under) {
		s.chosen, s.chosenAt = index, c.Now()
		if reduce {
			s.acted = true
			return true
		}
		c.After(MenuBlink / 2)
		return false
	}
	if s.chosen == index && !s.acted {
		since := c.Now().Sub(s.chosenAt)
		if since >= MenuBlink {
			s.acted = true
			c.After(0)
			return true
		}
		// Frames to the blink's second half and to the choice.
		if since < MenuBlink/2 {
			c.After(MenuBlink/2 - since)
		} else {
			c.After(MenuBlink - since)
		}
	}
	return false
}

// Separator adds a hairline between groups of items.
func (m *Menu) Separator() {
	ui.Box(m.c).Height(1).Margin(5, 9).Background(m.p.Line).Shrink(0)
}

// AfterClose schedules fn after the menu finishes closing.
func (m *Menu) AfterClose(fn func()) { m.st.afterClose = fn }
