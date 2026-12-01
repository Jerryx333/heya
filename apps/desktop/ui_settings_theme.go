package main

import (
	"os"
	"heya/apps/desktop/internal/flavor"
	"path/filepath"
	"strings"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"
)

// defaultThemeFile is ~/.config/heya/theme, next to the signing identity
// scripts/update-local.sh remembers.
func defaultThemeFile() string {
	home, err := os.UserHomeDir()
	if err != nil {
		return ""
	}
	return filepath.Join(home, ".config", flavor.ConfigDir(), "theme")
}

// loadTheme uses the theme saved last; none, or one this build does not
// know, is the first.
func (a *App) loadTheme() {
	if a.themeFile == "" {
		return
	}
	data, err := os.ReadFile(a.themeFile)
	if err != nil {
		return
	}
	kit.SetActiveTheme(kit.ThemeIndex(strings.TrimSpace(string(data))))
}

// shownSource is the look the windows are in: Settings' Mode, or Dark
// while a dark-only theme is in use.
func (a *App) shownSource() mygo.ThemeSource {
	if kit.Themes[kit.ActiveTheme()].DarkOnly {
		return mygo.ThemeDark
	}
	if a.appearance == "" {
		return mygo.ThemeSystem
	}
	return a.appearance
}

// applySource hands the windows shownSource when it changed; a start in
// System says nothing, as the windows already follow macOS.
func (a *App) applySource() {
	want := a.shownSource()
	have := a.sourceShown
	if have == "" {
		have = mygo.ThemeSystem
	}
	if want == have || a.setSource == nil {
		return
	}
	a.sourceShown = want
	a.setSource(want)
}

// setTheme switches every window at once and keeps the choice for the next
// start; a failed save only means the next start uses the first theme.
func (a *App) setTheme(i int) {
	kit.SetActiveTheme(i)
	a.applySource()
	a.invalidateWindows() // picked in Settings, the main window too
	if a.themeFile == "" {
		return
	}
	if err := os.MkdirAll(filepath.Dir(a.themeFile), 0o700); err != nil {
		return
	}
	tmp := a.themeFile + ".tmp"
	if err := os.WriteFile(tmp, []byte(kit.Themes[i].Key+"\n"), 0o600); err != nil {
		return
	}
	if err := os.Rename(tmp, a.themeFile); err != nil {
		_ = os.Remove(tmp)
	}
}

// defaultAppearanceFile is ~/.config/heya/appearance, next to the theme.
func defaultAppearanceFile() string {
	home, err := os.UserHomeDir()
	if err != nil {
		return ""
	}
	return filepath.Join(home, ".config", flavor.ConfigDir(), "appearance")
}

// loadAppearance applies the mode saved last; none, or one not known,
// follows macOS.
func (a *App) loadAppearance() {
	a.appearance = mygo.ThemeSystem
	if a.appearanceFile != "" {
		if data, err := os.ReadFile(a.appearanceFile); err == nil {
			switch s := mygo.ThemeSource(strings.TrimSpace(string(data))); s {
			case mygo.ThemeLight, mygo.ThemeDark:
				a.appearance = s
			}
		}
	}
	a.sourceShown = "" // at the start the windows follow macOS
	a.applySource()
}

// setAppearance switches every window at once and keeps the choice; System
// removes the file.
func (a *App) setAppearance(s mygo.ThemeSource) {
	a.appearance = s
	a.applySource()
	if a.appearanceFile == "" {
		return
	}
	if s == mygo.ThemeSystem {
		_ = os.Remove(a.appearanceFile)
		return
	}
	if err := os.MkdirAll(filepath.Dir(a.appearanceFile), 0o700); err != nil {
		return
	}
	tmp := a.appearanceFile + ".tmp"
	if err := os.WriteFile(tmp, []byte(string(s)+"\n"), 0o600); err != nil {
		return
	}
	if err := os.Rename(tmp, a.appearanceFile); err != nil {
		_ = os.Remove(tmp)
	}
}

// assistantNameSection is Settings → 通用: the name signed on the assistant's
// own messages (assistant_name.go). The owner types it and saves; the save
// applies at once and keeps across restarts, a blank goes back to "Heya".
func (a *App) assistantNameSection(c *ui.Context) {
	p := kit.Colors(c.Theme().Dark)
	settingsRow(c, locales.AssistantName(), locales.AssistantNameNote(), func() {
		ui.Row(c).Gap(8).Shrink(0).AlignItems(ui.Center).Children(func() {
			kit.FieldInput(c, &a.assistantNameDraft, locales.AssistantNamePlaceholder()).Width(160)
			if kit.PrimaryButton(c, locales.CommonSave()).Clicked() {
				a.saveAssistantName()
			}
		})
		switch {
		case a.assistantNameError != "":
			ui.Text(c, a.assistantNameError).FontSize(kit.FontCaption).TextColor(p.Danger).Padding(0, 6, 0, 0)
		case a.assistantNameSaved != "":
			ui.Text(c, a.assistantNameSaved).FontSize(kit.FontCaption).TextColor(p.Ink2).Padding(0, 6, 0, 0)
		}
	})
}
