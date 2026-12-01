package main

import (
	"maps"
	"os"
	"strconv"
	"strings"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/ui"
)

// All fields are used on the UI thread, as are the other local settings.
type shortcutsState struct {
	file       string
	values     map[string]string
	menus      map[string]*mygo.MenuItem
	register   func(string, func()) error
	unregister func(string)
	registered string
	recording  string
	errorID    string
	problem    error
}

func (a *App) shortcut(id string) string { return shortcutValue(a.keys.values, id) }

func (a *App) shortcutLog(message string) {
	if a.log != nil {
		a.log.Warn(message)
	}
}

func (a *App) loadShortcuts() {
	if a.keys.file == "" {
		return
	}
	data, err := os.ReadFile(a.keys.file)
	var values map[string]string
	if err == nil {
		values, err = decodeShortcuts(data)
	}
	if err != nil {
		values = map[string]string{}
		a.shortcutLog("shortcuts file unavailable or invalid; using defaults")
	}
	if maps.Equal(values, a.keys.values) {
		return
	}
	if err := a.applyShortcuts(values, false); err != nil {
		a.keys.errorID, a.keys.problem = "globalOpenHeya", err
		// The CLI cannot reserve an OS hotkey. Restore the last accepted file
		// as well as the running binding, so a restart keeps the original key.
		previous, _ := validShortcuts(a.keys.values)
		if err := writeShortcuts(a.keys.file, previous); err != nil {
			a.keys.problem = &shortcutProblem{kind: "write"}
			a.shortcutLog("shortcuts rollback save failed")
		}
	}
}

func (a *App) startMainShortcut(register func(string, func()) error, unregister func(string)) {
	a.keys.register, a.keys.unregister = register, unregister
	key := a.shortcut("globalOpenHeya")
	if err := registerMainShortcut(register, key, a.shortcutOpenMain, a.log); err != nil {
		a.keys.errorID, a.keys.problem = "globalOpenHeya", &shortcutProblem{kind: "occupied"}
		return
	}
	a.keys.registered = key
}

func (a *App) shortcutOpenMain() {
	if a.keys.recording != "" {
		a.saveRecordedShortcut(a.shortcut("globalOpenHeya"))
		a.invalidateWindows()
		return
	}
	// A toggle: pressed while Heya is the app in
	// front, it hides Heya and gives the screen back to the app before.
	if a.front && a.hideHeya != nil {
		a.hideHeya()
		return
	}
	a.openMain()
}

// replaceGlobal explicitly releases the old key first. Failed replacement
// restores it, and logs a separate fixed message if the OS refuses rollback.
func (a *App) replaceGlobal(key string) error {
	s := &a.keys
	if s.register == nil || s.registered == key {
		return nil
	}
	old := s.registered
	if old != "" {
		s.unregister(old)
	}
	if err := s.register(key, a.shortcutOpenMain); err != nil {
		s.registered = ""
		if old != "" {
			if err := s.register(old, a.shortcutOpenMain); err == nil {
				s.registered = old
			} else {
				a.shortcutLog("global shortcut rollback failed")
			}
		}
		a.shortcutLog("global shortcut registration failed")
		return &shortcutProblem{kind: "occupied"}
	}
	s.registered = key
	return nil
}

func (a *App) applyShortcuts(values map[string]string, persist bool) error {
	next, err := validShortcuts(values)
	if err != nil {
		return err
	}
	oldGlobal := a.keys.registered
	if err := a.replaceGlobal(shortcutValue(next, "globalOpenHeya")); err != nil {
		return err
	}
	if persist {
		if err := writeShortcuts(a.keys.file, next); err != nil {
			if a.keys.registered != oldGlobal {
				if oldGlobal != "" {
					_ = a.replaceGlobal(oldGlobal)
				} else {
					a.keys.unregister(a.keys.registered)
					a.keys.registered = ""
				}
			}
			return &shortcutProblem{kind: "write"}
		}
	}
	a.keys.values = next
	a.keys.problem = nil
	a.updateShortcutMenus()
	return nil
}

func (a *App) setShortcut(id, key string) error {
	if shortcutDefault(id) == "" {
		return &shortcutProblem{kind: "invalid"}
	}
	// Pick up a change the CLI wrote since the last two-second poll first:
	// saving from a stale copy would write it away. Only a
	// file that reads and holds a valid set counts; an unreadable one must
	// not reset the keys in use to the defaults.
	if data, err := os.ReadFile(a.keys.file); err == nil {
		if _, err := decodeShortcuts(data); err == nil {
			a.loadShortcuts()
		}
	}
	canonical, _, err := parseShortcut(key)
	if err != nil {
		return err
	}
	for _, item := range shortcutDefaults {
		other, _, _ := parseShortcut(a.shortcut(item.id))
		if item.id != id && canonical == other {
			return &shortcutProblem{kind: "duplicate", other: item.id}
		}
	}
	next := maps.Clone(a.keys.values)
	if next == nil {
		next = map[string]string{}
	}
	next[id] = canonical
	return a.applyShortcuts(next, true)
}

func (a *App) updateShortcutMenus() {
	for id, item := range a.keys.menus {
		key := a.shortcut(id)
		if a.keys.recording != "" {
			key = ""
		}
		item.SetAccelerator(key)
		if id == "openHeya" {
			item.SetLabel(a.openHeyaShortcutLabel())
		}
	}
}

func (a *App) cancelShortcutRecording() {
	if a.keys.recording == "" {
		return
	}
	a.keys.recording = ""
	a.updateShortcutMenus()
}

func (a *App) saveRecordedShortcut(key string) {
	id := a.keys.recording
	if id == "" {
		return
	}
	if id != "globalOpenHeya" && shortcutDead(key) { // the system-wide one is registered another way
		a.keys.errorID, a.keys.problem = id, &shortcutProblem{kind: "unsupported"}
		a.cancelShortcutRecording()
		return
	}
	a.keys.errorID, a.keys.problem = id, a.setShortcut(id, key)
	a.cancelShortcutRecording()
}

// windowKey is a shortcut as the window takes it, from the owner's setting
// ( 第 1 批留下的: ⌘1 and ⌘2 were written in, so a key moved in 快捷键
// moved the menu's and not the window's). False when the setting is not a
// key the window knows.
func windowKey(raw string) (ui.Modifiers, ui.Key, bool) {
	canonical, bits, err := parseShortcut(raw)
	if err != nil {
		return 0, 0, false
	}
	key := canonical[strings.LastIndex(canonical, "+")+1:] // "+" itself is "Plus" there
	var mods ui.Modifiers
	for bit, mod := range map[uint8]ui.Modifiers{1: ui.Cmd, 2: ui.Ctrl, 4: ui.Alt, 8: ui.Shift} {
		if bits&bit != 0 {
			mods |= mod
		}
	}
	if len(key) == 1 {
		switch r := key[0]; {
		case r >= 'A' && r <= 'Z':
			return mods, ui.KeyA + ui.Key(r-'A'), true
		case r >= '0' && r <= '9':
			return mods, ui.Key0 + ui.Key(r-'0'), true
		}
		if k, ok := map[byte]ui.Key{'-': ui.KeyMinus, '=': ui.KeyEqual, ',': ui.KeyComma, '.': ui.KeyPeriod, '/': ui.KeySlash,
			';': ui.KeySemicolon, '\'': ui.KeyQuote, '[': ui.KeyBracketLeft, ']': ui.KeyBracketRight, '\\': ui.KeyBackslash, '`': ui.KeyBackquote}[key[0]]; ok {
			return mods, k, true
		}
		return 0, 0, false
	}
	if n, err := strconv.Atoi(strings.TrimPrefix(key, "F")); err == nil && strings.HasPrefix(key, "F") && n >= 1 && n <= 12 {
		return mods, ui.KeyF1 + ui.Key(n-1), true
	}
	if len(key) == 4 && strings.HasPrefix(key, "Num") && key[3] >= '0' && key[3] <= '9' {
		return mods, ui.Key0 + ui.Key(key[3]-'0'), true // the keypad's digits type the same keys
	}
	// Plus and F13–F24 have no window key in mygo: the menu answers them.
	k, ok := map[string]ui.Key{"NumDec": ui.KeyPeriod, "NumSub": ui.KeyMinus, "NumDiv": ui.KeySlash, "Space": ui.KeySpace, "Tab": ui.KeyTab, "Backspace": ui.KeyBackspace, "Delete": ui.KeyDelete, "Insert": ui.KeyInsert,
		"Enter": ui.KeyEnter, "Up": ui.KeyUp, "Down": ui.KeyDown, "Left": ui.KeyLeft, "Right": ui.KeyRight, "Home": ui.KeyHome,
		"End": ui.KeyEnd, "PageUp": ui.KeyPageUp, "PageDown": ui.KeyPageDown, "Escape": ui.KeyEscape}[key]
	return mods, k, ok
}

// onKey binds the owner's key for id on the window or a field (each has its
// own OnShortcut, so it is passed in).
func (a *App) onKey(on func(ui.Modifiers, ui.Key, func()), id string, fn func()) {
	if mods, key, ok := windowKey(a.shortcut(id)); ok {
		on(mods, key, func() {
			if !a.trialExpired() {
				fn()
			}
		})
	}
}

// shortcutDead is whether a shortcut's key is one neither the window nor
// the menu answers: the recorder refuses it rather than save a key that does
// nothing. Plus, F13–F24 and PrintScreen are the menu's; media keys the
// recorder never takes.
func shortcutDead(raw string) bool {
	canonical, _, err := parseShortcut(raw)
	if err != nil {
		return false
	}
	switch canonical[strings.LastIndex(canonical, "+")+1:] {
	case "CapsLock", "NumLock", "ScrollLock", "NumAdd", "NumMult":
		return true
	}
	return false
}
