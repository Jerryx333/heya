package main

import (
	"github.com/egoist/mygo"
	"github.com/egoist/mygo/ui"
)

type appearanceHost struct{ a *App }

func (appearanceHost) Row(c *ui.Context, title, note string, end func()) {
	settingsRow(c, title, note, end)
}
func (appearanceHost) Section(c *ui.Context, title, note string, body func()) {
	seatSection(c, title, note, body)
}
func (h appearanceHost) SetAppearance(source mygo.ThemeSource) { h.a.setAppearance(source) }
func (h appearanceHost) SetTheme(index int)                    { h.a.setTheme(index) }
func (h appearanceHost) SetLanguage(tag string)                { h.a.setLanguage(tag) }
func (appearanceHost) LanguageChoices() []string               { return languageChoices }
func (appearanceHost) LanguageName(tag string) string          { return languageName(tag) }
func (appearanceHost) LanguageLabel(tag string) string         { return languageLabel(tag) }
