package main

import (
	"strings"

	"heya/apps/desktop/internal/ui/kit"

	"github.com/egoist/mygo/ui"
)

// firstScreenLanguage is the small 中文 / English switch at the top right of
// the screens before Heya is set up — the agreement and signing in — where
// Settings is not yet at hand. It is the same
// choice as Settings' Language, kept the same way; each language is named in
// itself, so either can be found by someone who reads only one.
func (a *App) firstScreenLanguage(c *ui.Context) {
	p := kit.Colors(c.Theme().Dark)
	shown := "en"
	if strings.HasPrefix(c.Locale(), "zh") {
		shown = "zh-Hans"
	}
	ui.Row(c).Gap(4).Padding(3).Radius(kit.RadiusBox).Background(p.Card2).Children(func() {
		for _, tag := range []string{"zh-Hans", "en"} {
			on := tag == shown
			name := map[string]string{"zh-Hans": "中文", "en": "English"}[tag] // l10n:content 语言名用它自己的文字写
			item := ui.ButtonBase(c).Label(name).Padding(4, 12).Radius(kit.RadiusControl)
			color := p.Ink2
			switch {
			case on:
				item.Background(p.Card).Border(1, p.Line)
				color = p.InkStrong
			case item.Hovered():
				color = p.Ink
			}
			item.Children(func() { ui.Text(c, name).FontSize(kit.FontBody).TextColor(color) })
			if item.Clicked() && !on {
				a.setLanguage(tag)
			}
		}
	})
}
