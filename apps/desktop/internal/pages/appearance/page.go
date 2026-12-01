package appearance

import (
	"github.com/egoist/mygo"
	"github.com/egoist/mygo/ui"
	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"
)

type Host interface {
	Row(*ui.Context, string, string, func())     // UI thread, calls the trailing control on UI.
	Section(*ui.Context, string, string, func()) // UI thread, calls the content on UI.
	SetAppearance(mygo.ThemeSource)              // UI thread.
	SetTheme(int)                                // UI thread.
	SetLanguage(string)                          // UI thread.
	LanguageChoices() []string                   // UI thread.
	LanguageName(string) string                  // UI thread.
	LanguageLabel(string) string                 // UI thread.
}
type Page struct{ host Host }

func New(host Host) *Page { return &Page{host: host} }

// Left has no transient controls to close.
func (p *Page) Left() {}

// appearances are the choices of Settings' Mode: follow macOS, or keep
// Heya light or dark whatever macOS is in.
func Choices() []struct {
	Source mygo.ThemeSource
	Name   string
} {
	return []struct {
		Source mygo.ThemeSource
		Name   string
	}{{mygo.ThemeSystem, locales.SettingsThemeSystem()}, {mygo.ThemeLight, locales.SettingsThemeLight()}, {mygo.ThemeDark, locales.SettingsThemeDark()}}
}

// appearanceMode is Settings' Mode: System, Light or Dark as one segmented
// row, the one in use raised like the chosen Settings tab.
func (a *Page) appearanceMode(c *ui.Context, mode string, appearance mygo.ThemeSource) {
	p := kit.Colors(c.Theme().Dark)
	note := locales.SettingsThemeSystemNote(mode)
	if appearance == mygo.ThemeLight || appearance == mygo.ThemeDark {
		note = locales.SettingsThemeFixedNote(map[mygo.ThemeSource]string{mygo.ThemeLight: locales.SettingsThemeLight(), mygo.ThemeDark: locales.SettingsThemeDark()}[appearance])
	}
	if t := kit.Themes[kit.ActiveTheme()]; t.DarkOnly {
		note = locales.SettingsThemeDarkOnlyNote(t.Name())
	}
	a.host.Row(c, locales.SettingsThemeMode(), note, func() {
		ui.Row(c).Shrink(0).Children(func() {
			ui.Row(c).Gap(4).Padding(3).Radius(kit.RadiusBox).Background(p.Card2).Children(func() {
				for _, m := range Choices() {
					on := appearance == m.Source || (appearance == "" && m.Source == mygo.ThemeSystem)
					item := ui.ButtonBase(c).Label(m.Name).Tooltip(locales.SettingsThemeModeHint(m.Name)).Padding(5, 14).Radius(kit.RadiusControl)
					color := p.Ink2
					switch {
					case on:
						item.Background(p.Card).Border(1, p.Line)
						color = p.InkStrong
					case item.Hovered():
						color = p.Ink
					}
					item.Children(func() { ui.Text(c, m.Name).FontSize(kit.FontBody).TextColor(color) })
					if item.Clicked() && !on {
						a.host.SetAppearance(m.Source)
					}
				}
			})
		})
	})
}

// languageSetting is Settings' Language: follow macOS, 简体中文 or English as
// one segmented row like Mode above; the choice shows at once.
func (a *Page) languageSetting(c *ui.Context, language string) {
	p := kit.Colors(c.Theme().Dark)
	shown := a.host.LanguageName(c.Locale())
	note := locales.LanguageNoteSystem(shown)
	if language != "" {
		note = locales.LanguageNoteFixed(a.host.LanguageName(language))
	}
	a.host.Row(c, locales.LanguageTitle(), note, func() {
		ui.Row(c).Shrink(0).Children(func() {
			ui.Row(c).Gap(4).Padding(3).Radius(kit.RadiusBox).Background(p.Card2).Children(func() {
				for _, choice := range a.host.LanguageChoices() {
					on := language == choice
					name := a.host.LanguageLabel(choice)
					item := ui.ButtonBase(c).Label(name).Tooltip(locales.LanguageTooltip(name)).Padding(5, 14).Radius(kit.RadiusControl)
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
						a.host.SetLanguage(choice)
					}
				}
			})
		})
	})
}

// appearanceTab is Settings' 通用 page (: language is not a theme):
// how Heya looks (mode, then the colors), its language, the task page. The
// colors: each one a small picture of Heya in it
// (its column, a card, the accent) in the look the system is in, the one in
// use outlined in the accent with a check.
func (a *Page) View(c *ui.Context, appearance mygo.ThemeSource, language string) {
	p := kit.Colors(c.Theme().Dark)
	dark := c.Theme().Dark
	mode := locales.SettingsThemeLight()
	if dark {
		mode = locales.SettingsThemeDark()
	}
	a.host.Section(c, locales.SettingsAppearance(), "", func() {
		a.appearanceMode(c, mode, appearance)
		kit.NavRule(c)
		a.host.Row(c, locales.SettingsThemeTheme(), locales.SettingsThemeThemeNote(mode), nil)
		ui.Row(c).Gap(12).Wrap().Padding(14).FillWidth().Children(func() {
			for i, t := range kit.Themes {
				look := t.Light
				if dark || t.DarkOnly {
					look = t.Dark
				}
				card := ui.ButtonBase(c).Label(t.Name()).Tooltip(locales.SettingsThemeThemeHint(t.Name())).Width(106).Padding(5).Radius(kit.RadiusBox).Border(1, p.ButtonLine)
				switch {
				case i == kit.ActiveTheme():
					card.Border(2, p.Accent).Padding(4)
				case card.Hovered():
					card.Background(p.Card2)
				}
				card.Children(func() {
					ui.Column(c).Gap(7).FillWidth().Children(func() {
						themePreview(c, look, t.Emblem)
						ui.Row(c).Gap(5).AlignItems(ui.Center).Padding(0, 3, 2, 3).Children(func() {
							ui.Text(c, t.Name()).FontSize(kit.FontBody).TextColor(p.Ink).Grow(1)
							if i == kit.ActiveTheme() {
								ui.Icon(c, kit.IconCheck).FontSize(12).TextColor(p.Accent)
							}
						})
					})
				})
				if card.Clicked() && i != kit.ActiveTheme() {
					a.host.SetTheme(i)
				}
			}
		})
		kit.NavRule(c)
		a.languageSetting(c, language)
	})
}

// themePreview is a theme in miniature: the left column with two rows, a
// card with a line of text, and the accent.
func themePreview(c *ui.Context, look kit.Palette, emblem []string) {
	ui.Row(c).Height(64).FillWidth().Radius(kit.RadiusControl).Background(look.Ground).Border(1, look.Line).Clip().Children(func() {
		ui.Column(c).Width(26).FillHeight().Background(look.Nav).Padding(8, 5).Gap(5).Children(func() {
			ui.Box(c).Height(5).FillWidth().Radius(2).Background(look.Ink3.Alpha(0.6))
			ui.Box(c).Height(5).FillWidth().Radius(2).Background(look.AccentSoft)
		})
		ui.Column(c).Grow(1).Padding(8, 7).Gap(7).Children(func() {
			ui.Column(c).FillWidth().Height(24).Radius(5).Background(look.Card).Border(1, look.Line).Padding(6).Gap(4).Children(func() {
				ui.Box(c).Height(4).Width(36).Radius(2).Background(look.Ink.Alpha(0.7))
				ui.Box(c).Height(3).Width(24).Radius(2).Background(look.Ink3.Alpha(0.6))
			})
			pill := float32(30)
			if len(emblem) > 0 {
				pill = 22 // room for the emblem beside it
			}
			ui.Box(c).Height(9).Width(pill).Radius(5).Background(look.Accent)
		})
		pixelEmblem(c, look, emblem)
	})
}

// pixelEmblem draws a theme's emblem in the preview's bottom right corner,
// one square per pixel, as Mayoi's theme cards do.
func pixelEmblem(c *ui.Context, look kit.Palette, rows []string) {
	if len(rows) == 0 {
		return
	}
	const px = 4
	ink := map[byte]ui.Color{'a': look.Accent, 'b': look.Amber, 'i': look.Ink, 'g': look.Ground}
	ui.Column(c).Absolute().Right(5).Bottom(5).Children(func() {
		for _, row := range rows {
			ui.Row(c).Children(func() {
				for i := 0; i < len(row); i++ {
					cell := ui.Box(c).Size(px, px)
					if color, ok := ink[row[i]]; ok {
						cell.Background(color)
					}
				}
			})
		}
	})
}
