package main

import (
	"time"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"
)

// arrival is one companion just come online ( 「有人上线就给一个
// heya app 内的通知吧。出现后自动消失。可以设置为几秒后自动消失」): heya
// says who and for how many seconds (the English page's settings); the
// banner shows from when it came for that long, so a window hidden meanwhile
// does not show a stale one later.
type arrival struct {
	name, title string
	shown       time.Duration
	at          time.Time
}

// arrivalsShown is how many banners stack at most; an older one gives way.
const arrivalsShown = 3

// circleOnline comes from the live stream, off the main thread.
func (a *App) circleOnline(name, title string, seconds int) {
	if a.signedOut.Load() || a.trialLocked.Load() {
		return
	}
	at := a.now()
	a.uiUpdate(func() {
		kept := a.arrivals[:0]
		for _, old := range a.arrivals {
			if old.name != name {
				kept = append(kept, old)
			}
		}
		a.arrivals = append(kept, arrival{name: name, title: title, shown: time.Duration(seconds) * time.Second, at: at})
		if len(a.arrivals) > arrivalsShown {
			a.arrivals = a.arrivals[len(a.arrivals)-arrivalsShown:]
		}
	})
}

// arrivalsToast stacks the banners at the window's top right, over the page;
// a click puts one away early.
func (a *App) arrivalsToast(c *ui.Context) {
	if len(a.arrivals) == 0 {
		return
	}
	now := a.now()
	kept := a.arrivals[:0]
	for _, one := range a.arrivals {
		if now.Sub(one.at) < one.shown {
			kept = append(kept, one)
		}
	}
	a.arrivals = kept
	if len(kept) == 0 {
		return
	}
	p := kit.Colors(c.Theme().Dark)
	next := time.Duration(0)
	ui.Column(c).Gap(8).Attach(ui.AnchorTopRight, ui.AnchorTopRight).Top(16).Right(16).Children(func() {
		for i, one := range kept {
			if left := one.shown - now.Sub(one.at); next == 0 || left < next {
				next = left
			}
			toast := ui.ButtonBase(c.Key(one.name)).Padding(9, 14).Radius(kit.RadiusBox).Background(p.Card).Border(1, p.Line).
				Shadow(0, 8, 24, 0, kit.ShadowColor(p, 0.14))
			toast.Children(func() {
				ui.Row(c).Gap(8).AlignItems(ui.Center).Children(func() {
					ui.Box(c).Size(8, 8).Radius(4).Background(p.Accent)
					ui.Text(c, locales.CircleOnlineToast(one.name)).FontSize(kit.FontBody).TextColor(p.Ink).MaxLines(1).Unselectable()
					if one.title != "" {
						ui.Text(c, one.title).FontSize(kit.FontCaption).TextColor(p.Ink2).MaxLines(1).Unselectable()
					}
				})
			})
			if toast.Clicked() {
				a.arrivals[i].shown = 0
			}
		}
	})
	c.After(next)
}
