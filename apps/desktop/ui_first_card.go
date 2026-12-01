package main

import (
	"heya/apps/desktop/internal/ui/kit"

	"github.com/egoist/mygo/ui"
)

// The first-use screens ( 第 5 批, 统一规范版「第一次使用」): the agreement,
// signing in, the locked and pairing pages are each one card in the window's
// middle, Heya's mark at its top; a wait is a turning line of words, a
// failure the red row the task page and Settings use, and a page that can
// mend itself gives no button.

const firstCardWidth = 500

// firstCard is the window: the ground, and the card in its middle; lang puts
// the 中文 / English switch at the card's top right (where Settings is
// not yet at hand).
func (a *App) firstCard(c *ui.Context, lang bool, body func()) {
	p := kit.Colors(c.Theme().Dark)
	firstPage(c, func() {
		ui.Column(c).Width(firstCardWidth).Shrink(1).Gap(14).Padding(24, 28).Radius(kit.RadiusBox).
			Border(1, p.Line).Background(p.Card).Children(func() {
			ui.Row(c).Gap(8).AlignItems(ui.Center).FillWidth().Children(func() {
				heyaMark(c)
				if lang {
					ui.Spacer(c)
					a.firstScreenLanguage(c)
				}
			})
			body()
		})
	})
}

// heyaMark is Heya's mark and name, small, at a first-use card's top.
func heyaMark(c *ui.Context) {
	p := kit.Colors(c.Theme().Dark)
	ui.Row(c).Gap(8).AlignItems(ui.Center).Unselectable().Children(func() {
		ui.Box(c).Size(22, 22).Radius(6).Background(p.Accent).Children(func() {
			ui.Text(c, "H").FontSize(kit.FontBody).Bold().TextColor(p.OnAccent).Margin(ui.Auto) // l10n:content 标志里的字母
		})
		ui.Text(c, "Heya").FontSize(kit.FontBody).Bold().TextColor(p.InkStrong) // l10n:content 产品名
	})
}

// firstTitle is a first-use card's heading.
func firstTitle(c *ui.Context, text string) {
	ui.Text(c, text).FontSize(kit.FontTitle).Bold().TextColor(kit.Colors(c.Theme().Dark).InkStrong).LineHeight(1.3).Pretty()
}

// firstNote is the line under a heading.
func firstNote(c *ui.Context, text string) {
	ui.Text(c, text).FontSize(kit.FontBody).TextColor(kit.Colors(c.Theme().Dark).Ink2).LineHeight(1.5).Pretty()
}

// waitLine is a wait: the turning mark and what it waits for.
func (a *App) waitLine(c *ui.Context, text string) {
	p := kit.Colors(c.Theme().Dark)
	ui.Row(c).Gap(8).AlignItems(ui.Center).Children(func() {
		a.spinner(c)
		ui.Text(c, text).FontSize(kit.FontBody).TextColor(p.Ink2).LineHeight(1.45).Pretty().Shrink(1)
	})
}

// fieldError is a problem with what was typed or with one row: red words
// right under it, not a red row (the field's or the row's own).
func fieldError(c *ui.Context, message string) {
	ui.Text(c, message).FontSize(kit.FontBody).TextColor(kit.Colors(c.Theme().Dark).Danger).LineHeight(1.4).Pretty().Selectable()
}

// problemLine is a fieldError when field, else an errorRow: one place's
// failures can be either (what was typed, or the request that went wrong).
func problemLine(c *ui.Context, message string, field bool) {
	if field {
		fieldError(c, message)
		return
	}
	kit.ErrorRow(c, message)
}

// statusCard is the locked and pairing pages' card (统一规范版 第 12 屏): an
// icon, one sentence, a note, and one way out; a page that comes back by
// itself has a wait line in place of the button.
func (a *App) statusCard(c *ui.Context, icon *ui.SVG, danger bool, title, note string, body func()) {
	p := kit.Colors(c.Theme().Dark)
	firstPage(c, func() {
		ui.Column(c).Width(firstCardWidth).Shrink(1).Gap(12).Padding(28).Radius(kit.RadiusBox).AlignItems(ui.Center).
			Border(1, p.Line).Background(p.Card).Children(func() {
			tint := p.Accent
			if danger {
				tint = p.Danger
			}
			ui.Box(c).Size(40, 40).Radius(20).Background(tint.Alpha(0.1)).Unselectable().Children(func() {
				ui.Icon(c, icon).FontSize(18).TextColor(tint).Margin(ui.Auto)
			})
			if title != "" {
				ui.Text(c, title).FontSize(kit.FontSection).Bold().TextColor(p.InkStrong).TextAlign(ui.Center).LineHeight(1.35).Pretty()
			}
			if note != "" {
				ui.Text(c, note).FontSize(kit.FontBody).TextColor(p.Ink2).TextAlign(ui.Center).LineHeight(1.5).Pretty()
			}
			if body != nil {
				body()
			}
		})
	})
}

// firstPage is the ground a first-use card sits on: the card in the middle
// of what is there for it (below Settings' title bar too) from the first
// frame on, and a scroll round it once that is too short for it.
func firstPage(c *ui.Context, card func()) {
	p := kit.Colors(c.Theme().Dark)
	ui.Column(c).Fill().Background(p.Ground).AlignItems(ui.Center).Children(func() {
		ui.Spacer(c)
		ui.Scroll(c).FillWidth().Shrink(1).MinHeight(0).Children(func() {
			ui.Column(c).FillWidth().Padding(40, 24).AlignItems(ui.Center).Children(card)
		})
		ui.Spacer(c)
	})
}
