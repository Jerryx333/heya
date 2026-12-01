package main

import (
	"context"
	"os"
	"strings"
	"time"

	"heya/apps/desktop/internal/report"

	"github.com/egoist/mygo"
)

// localSettingsStamp is what watchLocalSettings compares: each file's
// modification time, zero when it is not there.
type localSettingsStamp [7]time.Time

func (a *App) localSettingsStamp() localSettingsStamp {
	var stamp localSettingsStamp
	for i, path := range []string{a.themeFile, a.appearanceFile, a.crashChoiceFile, a.taskPageFile, a.languageFile, a.assistantNameFile, a.keys.file} {
		if path == "" {
			continue
		}
		if info, err := os.Stat(path); err == nil {
			stamp[i] = info.ModTime()
		}
	}
	return stamp
}

// watchLocalSettings looks at the theme, appearance, language, task page and crash-report files
// every two seconds: `heya app theme` or `heya app crash-reports` from a task's
// AI writes them (`heya app task-page`), and this Heya takes the change at once. Its own
// saves change the files too; reading them back changes nothing.
func (a *App) watchLocalSettings(ctx context.Context) {
	last := a.localSettingsStamp()
	tick := time.NewTicker(2 * time.Second)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
			if now := a.localSettingsStamp(); now != last {
				last = now
				a.uiUpdate(a.reloadLocalSettings)
			}
		}
	}
}

// reloadLocalSettings, on the UI thread: the files as they are now.
func (a *App) reloadLocalSettings() {
	a.readAssistantName(true)
	a.loadShortcuts()
	a.loadTheme()
	mode := mygo.ThemeSystem
	if a.appearanceFile != "" {
		if data, err := os.ReadFile(a.appearanceFile); err == nil {
			switch s := mygo.ThemeSource(strings.TrimSpace(string(data))); s {
			case mygo.ThemeLight, mygo.ThemeDark:
				mode = s
			}
		}
	}
	a.appearance = mode
	a.applySource()
	if before := a.language; a.languageFile != "" {
		a.language = ""
		if data, err := os.ReadFile(a.languageFile); err == nil {
			a.language = knownLanguage(strings.TrimSpace(string(data)))
		}
		if a.language != before && a.setLocale != nil {
			a.setLocale(a.language)
		}
	}
	if a.crashChoiceFile != "" {
		a.crashChoice = report.LoadChoice(a.crashChoiceFile)
	}
	if a.taskPageFile != "" {
		a.loadTaskPage()
	}
	a.invalidateWindows()
}
