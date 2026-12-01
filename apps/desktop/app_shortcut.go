package main

import "log/slog"

// registerMainShortcut runs once when the native app is ready, independently
// of menu relabelling. Backend errors can contain arbitrary text: only log
// the fixed message, using report's existing msg whitelist field.
func registerMainShortcut(register func(string, func()) error, key string, openMain func(), log *slog.Logger) error {
	if err := register(key, openMain); err != nil {
		if log != nil {
			log.Warn("global shortcut registration failed")
		}
		return err
	}
	return nil
}

type mainWindowTarget interface {
	Show()
	Restore()
	Focus()
}

// Focus also activates the app on macOS (mygo's darwin/window.go).
func focusMainWindow(win mainWindowTarget) {
	win.Show()
	win.Restore()
	win.Focus()
}
