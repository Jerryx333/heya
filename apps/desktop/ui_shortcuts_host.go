package main

import "github.com/egoist/mygo/ui"

type shortcutsHost struct{ a *App }

func (shortcutsHost) Name(id string) string      { return shortcutName(id) }
func (h shortcutsHost) Symbols(id string) string { return shortcutSymbols(h.a.shortcut(id)) }
func (h shortcutsHost) CancelRecording()         { h.a.cancelShortcutRecording() }
func (h shortcutsHost) UpdateMenus()             { h.a.updateShortcutMenus() }
func (h shortcutsHost) StartRecording(id string) {
	a := h.a
	a.keys.recording, a.keys.errorID, a.keys.problem = id, "", nil
	a.updateShortcutMenus()
}
func (h shortcutsHost) RecordInput(ev ui.InputEvent) bool { return h.a.recordShortcutInput(ev) }
func (h shortcutsHost) Reset(id string) string {
	a := h.a
	a.cancelShortcutRecording()
	a.keys.errorID, a.keys.problem = id, a.setShortcut(id, shortcutDefault(id))
	return shortcutProblemText(a.keys.problem)
}
func (h shortcutsHost) ResetAll() string {
	a := h.a
	a.cancelShortcutRecording()
	a.keys.errorID, a.keys.problem = "all", a.applyShortcuts(map[string]string{}, true)
	return shortcutProblemText(a.keys.problem)
}
func shortcutProblemText(err error) string {
	if err == nil {
		return ""
	}
	return shortcutErrorText(err)
}
func (a *App) shortcutsSettings(c *ui.Context) {
	ids := make([]string, 0, len(shortcutDefaults))
	for _, item := range shortcutDefaults {
		ids = append(ids, item.id)
	}
	a.shortcutPage.View(c, ids, a.keys.recording, a.keys.errorID, shortcutProblemText(a.keys.problem))
}
