package main

import (
	"errors"
	"fmt"
	"runtime"
	"strings"

	"heya/apps/desktop/locales"

	"github.com/egoist/mygo/ui"
)

func shortcutName(id string) string {
	switch id {
	case "newTask":
		return locales.MenuNewTask()
	case "nextNeeds":
		return locales.MenuNextNeeds()
	case "highlights":
		return locales.MenuHighlights()
	case "today":
		return locales.MenuToday()
	case "english":
		return locales.ShortcutsEnglish()
	case "openHeya":
		return locales.MenuOpenHeya()
	case "search":
		return locales.MenuSearch()
	case "findInConversation":
		return locales.MenuFindInConversation()
	case "settings":
		return locales.MenuSettings()
	case "globalOpenHeya":
		return locales.ShortcutsGlobalOpen()
	}
	return ""
}

func shortcutSymbols(raw string) string {
	return shortcutSymbolsFor(raw, runtime.GOOS)
}

func shortcutSymbolsFor(raw, goos string) string {
	key, _, err := parseShortcut(raw)
	if err != nil {
		return raw
	}
	parts := strings.Split(key, "+")
	if goos == "windows" {
		parts = strings.Split(strings.Replace(key, "CmdOrCtrl+Ctrl+", "Ctrl+", 1), "+")
		for i, part := range parts {
			switch part {
			case "CmdOrCtrl":
				parts[i] = "Ctrl"
			case "Plus":
				parts[i] = "+"
			}
		}
		return strings.Join(parts, "+")
	}
	symbols := map[string]string{"CmdOrCtrl": "⌘", "Ctrl": "⌃", "Alt": "⌥", "Shift": "⇧", "Plus": "+",
		"PageUp": "⇞", "PageDown": "⇟", "Backspace": "⌫", "Delete": "⌦", "Escape": "⎋", "Enter": "↩", "Space": "␣", "Tab": "⇥",
		"Left": "←", "Right": "→", "Up": "↑", "Down": "↓", "Home": "↖", "End": "↘"}
	for i, part := range parts {
		if symbol := symbols[part]; symbol != "" {
			parts[i] = symbol
		}
	}
	return strings.Join(parts, "")
}

func (a *App) openHeyaShortcutLabel() string {
	return locales.MenuOpenHeyaGlobal(shortcutSymbols(a.shortcut("globalOpenHeya")))
}

func shortcutErrorText(err error) string {
	var problem *shortcutProblem
	if !errors.As(err, &problem) {
		return locales.ShortcutsInvalid()
	}
	switch problem.kind {
	case "duplicate":
		return locales.ShortcutsDuplicate(shortcutName(problem.other))
	case "needModifier":
		return locales.ShortcutsNeedModifier()
	case "occupied":
		return locales.ShortcutsOccupied()
	case "reserved":
		return locales.ShortcutsReserved()
	case "unsupported":
		return locales.ShortcutsUnsupported()
	case "write":
		return locales.ShortcutsWriteFailed()
	}
	return locales.ShortcutsInvalid()
}

func (a *App) recordShortcutInput(ev ui.InputEvent) bool {
	if ev.Kind == ui.InputCommand {
		// macOS delivers Edit-menu keys as commands before the view sees a
		// keydown (mygo ui/input.go commandKeys). Only the recorder translates
		// them; the Edit menu and ordinary text editing remain untouched.
		key := map[string]string{"copy": "CmdOrCtrl+C", "cut": "CmdOrCtrl+X", "paste": "CmdOrCtrl+V",
			"selectAll": "CmdOrCtrl+A", "undo": "CmdOrCtrl+Z", "redo": "CmdOrCtrl+Shift+Z",
			"pasteAndMatchStyle": "CmdOrCtrl+Alt+Shift+V"}[ev.Text]
		if key != "" {
			a.saveRecordedShortcut(key)
		}
		return true
	}
	if ev.Kind == ui.InputKeyUp || ev.Kind == ui.InputText {
		return true
	}
	if ev.Kind != ui.InputKeyDown {
		return false
	}
	if ev.Repeat {
		return true
	}
	if ev.Key == ui.KeyEscape {
		a.cancelShortcutRecording()
		return true
	}
	key := shortcutInputKey(ev)
	if key == "" {
		return true
	} // a modifier on its own is not a combination
	var parts []string
	for _, mod := range []struct {
		mask ui.Modifiers
		name string
	}{{ui.Super, "CmdOrCtrl"}, {ui.Ctrl, "Ctrl"}, {ui.Alt, "Alt"}, {ui.Shift, "Shift"}} {
		if ev.Mods&mod.mask != 0 {
			parts = append(parts, mod.name)
		}
	}
	a.saveRecordedShortcut(strings.Join(append(parts, key), "+"))
	return true
}

func shortcutInputKey(ev ui.InputEvent) string {
	if ev.Code >= ui.CodeNumpad1 && ev.Code <= ui.CodeNumpad9 {
		return fmt.Sprintf("Num%d", ev.Code-ui.CodeNumpad1+1)
	}
	if named := map[ui.KeyCode]string{ui.CodeNumpad0: "Num0", ui.CodeNumpadDecimal: "NumDec", ui.CodeNumpadAdd: "NumAdd",
		ui.CodeNumpadSubtract: "NumSub", ui.CodeNumpadMultiply: "NumMult", ui.CodeNumpadDivide: "NumDiv", ui.CodeNumpadEnter: "Enter",
		ui.CodeCapsLock: "CapsLock", ui.CodeNumLock: "NumLock", ui.CodeScrollLock: "ScrollLock", ui.CodePrintScreen: "PrintScreen"}[ev.Code]; named != "" {
		return named
	}
	key := ev.Key
	if key == ui.KeyUnknown {
		key = ev.PhysicalKey
	}
	if key >= ui.KeyA && key <= ui.KeyZ {
		return string(rune('A' + key - ui.KeyA))
	}
	if key >= ui.Key0 && key <= ui.Key9 {
		return string(rune('0' + key - ui.Key0))
	}
	if key >= ui.KeyF1 && key <= ui.KeyF12 {
		return fmt.Sprintf("F%d", key-ui.KeyF1+1)
	}
	if key != ui.KeyUnknown {
		return map[ui.Key]string{ui.KeyEnter: "Enter", ui.KeyTab: "Tab", ui.KeySpace: "Space", ui.KeyBackspace: "Backspace", ui.KeyDelete: "Delete", ui.KeyInsert: "Insert",
			ui.KeyHome: "Home", ui.KeyEnd: "End", ui.KeyPageUp: "PageUp", ui.KeyPageDown: "PageDown", ui.KeyLeft: "Left", ui.KeyRight: "Right", ui.KeyUp: "Up", ui.KeyDown: "Down",
			ui.KeyMinus: "-", ui.KeyEqual: "=", ui.KeyComma: ",", ui.KeyPeriod: ".", ui.KeySlash: "/", ui.KeySemicolon: ";", ui.KeyQuote: "'",
			ui.KeyBracketLeft: "[", ui.KeyBracketRight: "]", ui.KeyBackslash: "\\", ui.KeyBackquote: "`"}[key]
	}
	if ev.Code >= ui.CodeF13 && ev.Code <= ui.CodeF24 {
		return fmt.Sprintf("F%d", ev.Code-ui.CodeF13+13)
	}
	return ""
}
