package main

import (
	"net/url"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/firstrun"
	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"
)

// The free source in the first-run guide (docs/proposals/free-sources.md):
// a card for a friend with no AI, then the page that waits for 小浣熊 to be
// installed and signed in. Heya never asks for the friend's password or key.

func (a *App) guideFreeCard(c *ui.Context, g firstrun.Snapshot) {
	p := kit.Colors(c.Theme().Dark)
	off := g.Running || g.Fixed != "" && !g.FixedFree
	card := ui.ButtonBase(c).FillWidth().Padding(14).Radius(kit.RadiusBox).Border(1, p.Line).Background(p.Card).Disabled(off)
	if card.Hovered() && !off {
		card.Border(1, p.AccentLine)
	}
	card.Children(func() {
		ui.Row(c).Gap(12).AlignItems(ui.Center).Grow(1).Children(func() {
			ui.Icon(c, kit.IconHand).FontSize(22).TextColor(p.Ink)
			ui.Column(c).Gap(3).Grow(1).Children(func() {
				ui.Text(c, locales.OnboardingFreeTitle()).FontSize(kit.FontEmphasis).Bold().TextColor(p.InkStrong)
				ui.Text(c, locales.OnboardingFreeDetail(firstrun.Xhz.Label)).FontSize(kit.FontBody).TextColor(p.Ink2)
			})
			kit.Tag(c, locales.OnboardingFreeTag())
		})
	})
	if card.Clicked() && !off {
		a.guide.ChooseFree(a.context())
	}
}

// guideFree is the wait for 小浣熊: what is missing, a button to it, and that
// Heya goes on by itself.
func (a *App) guideFree(c *ui.Context, g firstrun.Snapshot) {
	p := kit.Colors(c.Theme().Dark)
	x := firstrun.Xhz
	ui.Text(c, locales.OnboardingFreeIntro(x.Label)).FontSize(kit.FontBody).TextColor(p.Ink).LineHeight(1.45).Pretty()
	step := func(n, title string, done bool, button string, open func()) {
		ui.Row(c).Gap(10).AlignItems(ui.Center).FillWidth().Children(func() {
			if done {
				ui.Icon(c, kit.IconCheck).FontSize(14).TextColor(p.Online)
			} else {
				ui.Text(c, n).FontSize(kit.FontBody).Bold().TextColor(p.Accent)
			}
			ui.Text(c, title).FontSize(kit.FontBody).TextColor(p.Ink).Grow(1)
			if !done && button != "" && kit.OutlineButton(c, button).Clicked() {
				open()
			}
		})
	}
	step("1", locales.OnboardingFreeInstall(x.Label), g.FreeApp, locales.OnboardingFreeDownload(x.Label), func() { c.OpenURL(x.Download) })
	step("2", locales.OnboardingFreeSignIn(x.Label), g.FreeSigned, map[bool]string{true: locales.OnboardingFreeOpen(x.Label)}[g.FreeApp], func() {
		c.OpenURL((&url.URL{Scheme: "file", Path: x.App}).String())
	})
	if !(g.FreeApp && g.FreeSigned) {
		a.waitLine(c, locales.OnboardingFreeWaiting())
	}
	ui.Text(c, locales.OnboardingFreeNote(x.Label)).
		FontSize(kit.FontCaption).TextColor(p.Ink3).LineHeight(1.45).Pretty()
	if g.Running && kit.AccentTextButton(c, locales.OnboardingOtherAI()).Clicked() {
		a.guide.Back()
	}
}
