package main

import (
	"heya/apps/desktop/internal/ui/kit"

	"github.com/egoist/mygo/ui"
)

// The Settings pages share one frame:
// a fixed header with the page's icon, name and line, then one left-aligned
// column of titled cards, up to 624px wide. Rows keep their action at their right end; an
// action that cannot be undone sits last in the row's ⋯ menu, in red.

// settingsPageHeader is the strip over a page: its icon on the accent, the
// name, what it is for, and whatever the page puts at the right (the skills'
// 在用/精选). The hairline under it is the only rule the header needs.
func settingsPageHeader(c *ui.Context, tab string, end func()) {
	p := kit.Colors(c.Theme().Dark)
	ui.Column(c).FillWidth().Shrink(0).Children(func() {
		ui.Row(c).FillWidth().Padding(18, 28, 18, 28).Gap(13).AlignItems(ui.Center).Children(func() {
			ui.Box(c).Size(34, 34).Radius(kit.RadiusBox).Background(p.Accent).Shrink(0).Children(func() {
				ui.Icon(c, settingsInfos()[tab].icon).FontSize(17).TextColor(p.OnAccent).Margin(ui.Auto)
			})
			ui.Column(c).Gap(2).Grow(1).Shrink(1).Children(func() {
				ui.Text(c, settingsTabNames()[tab]).FontSize(kit.FontSection).Bold().TextColor(p.InkStrong).SingleLine()
				if note := settingsInfos()[tab].note; note != "" {
					ui.Text(c, note).FontSize(kit.FontBody).TextColor(p.Ink2).LineHeight(1.4).SingleLine()
				}
				if sync := settingsInfos()[tab].sync; sync != "" {
					ui.Text(c, sync).FontSize(kit.FontCaption).TextColor(p.Ink3).LineHeight(1.4).Pretty()
				}
			})
			if end != nil {
				end()
			}
		})
		ui.Box(c).Height(1).FillWidth().Background(p.Line)
	})
}

// settingsRow is one line of a card: its name and what it is, and whatever
// the page puts at its right. The whole row is not a button; each action is.
func settingsRow(c *ui.Context, label, note string, end func()) {
	p := kit.Colors(c.Theme().Dark)
	ui.Row(c).Padding(11, 14).Gap(12).AlignItems(ui.Center).FillWidth().Children(func() {
		ui.Column(c).Gap(3).Grow(1).Shrink(1).Children(func() {
			ui.Text(c, label).FontSize(kit.FontBody).TextColor(p.InkStrong).SingleLine()
			if note != "" {
				ui.Text(c, note).FontSize(kit.FontCaption).TextColor(p.Ink2).LineHeight(1.4).Pretty()
			}
		})
		if end != nil {
			end()
		}
	})
}

// settingsStatus is a state word in a row: green with ✓, red without it, or a
// quiet third for unknown.
func settingsStatus(c *ui.Context, text, state string) {
	p := kit.Colors(c.Theme().Dark)
	color := p.Ink2
	switch state {
	case "ok":
		color = p.Online
	case "missing":
		color = p.Danger
	case "warn":
		color = p.Amber
	}
	ui.Text(c, text).FontSize(kit.FontBody).TextColor(color).Shrink(0)
}

// settingsMenuButton is a row's ⋯: named for assistive technology and tests,
// and lit while its menu is open.
func (a *App) settingsMenuButton(c *ui.Context, key, label string) (ui.Element, *bool) {
	return a.dotsMenu(c, "settings:"+key, label)
}
