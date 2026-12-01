package main

import (
	"os"
	"heya/apps/desktop/internal/flavor"
	"path/filepath"
	"strings"

	"github.com/egoist/mygo/i18n"

	"heya/apps/desktop/locales"
)

// The languages Heya is written in, as Settings lists them; "" follows
// macOS. The words themselves are the catalogs in locales/ (docs/design/i18n.md).
var languageChoices = []string{"", "zh-Hans", "en"}

// defaultLanguageFile is ~/.config/heya/language, next to the theme. It
// holds the choice of Settings, a tag or nothing: mygo keeps the language
// it shows, but not whether that follows macOS.
func defaultLanguageFile() string {
	home, err := os.UserHomeDir()
	if err != nil {
		return ""
	}
	return filepath.Join(home, ".config", flavor.ConfigDir(), "language")
}

// knownLanguage returns tag when Settings lists it, else "".
func knownLanguage(tag string) string {
	for _, choice := range languageChoices {
		if choice != "" && choice == tag {
			return tag
		}
	}
	return ""
}

// loadLanguage shows the language chosen last; none, or one this build does
// not know, follows macOS, which is what mygo does unasked.
func (a *App) loadLanguage() {
	a.language = ""
	if a.languageFile == "" {
		return
	}
	data, err := os.ReadFile(a.languageFile)
	if err != nil {
		return
	}
	a.language = knownLanguage(strings.TrimSpace(string(data)))
	if a.language != "" && a.setLocale != nil {
		a.setLocale(a.language)
	}
}

// setLanguage shows tag at once, "" for the language of macOS, and keeps the
// choice; following macOS removes the file. What was said once (window
// titles, the menus) is said again by relabel as mygo reports the change.
func (a *App) setLanguage(tag string) {
	tag = knownLanguage(tag)
	a.language = tag
	if a.setLocale != nil {
		a.setLocale(tag)
	}
	a.invalidateWindows()
	if a.languageFile == "" {
		return
	}
	if tag == "" {
		_ = os.Remove(a.languageFile)
		return
	}
	if err := os.MkdirAll(filepath.Dir(a.languageFile), 0o700); err != nil {
		return
	}
	tmp := a.languageFile + ".tmp"
	if err := os.WriteFile(tmp, []byte(tag+"\n"), 0o600); err != nil {
		return
	}
	if err := os.Rename(tmp, a.languageFile); err != nil {
		_ = os.Remove(tmp)
	}
}

// languageName is the language shown, named in itself ("简体中文").
func languageName(tag string) string {
	if tag == "" {
		tag = "zh-Hans" // the catalogs' source, which "" says
	}
	if name := i18n.Autonym(tag); name != "" {
		return name
	}
	return tag
}

// languageLabel names a choice of Settings: a language in itself, following
// macOS in the language shown.
func languageLabel(choice string) string {
	if choice == "" {
		return locales.LanguageSystem()
	}
	return languageName(choice)
}
