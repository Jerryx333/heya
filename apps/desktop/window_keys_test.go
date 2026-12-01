package main

import (
	"runtime"
	"testing"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/locales"
)

// TestWindowKeys: the window's keys are the owner's from 快捷键, not written
// in (: ⌘1 and ⌘2 stayed after the menu's moved).
func TestWindowKeys(t *testing.T) {
	for raw, want := range map[string]struct {
		mods ui.Modifiers
		key  ui.Key
	}{
		"CmdOrCtrl+1":       {ui.Cmd, ui.Key1},
		"CmdOrCtrl+Shift+2": {ui.Cmd | ui.Shift, ui.Key2},
		"Alt+A":             {ui.Alt, ui.KeyA},
		"CmdOrCtrl+,":       {ui.Cmd, ui.KeyComma},
		"Ctrl+F5":           {ui.Ctrl, ui.KeyF5},
		"CmdOrCtrl+Up":      {ui.Cmd, ui.KeyUp},
		"CmdOrCtrl+Num3":    {ui.Cmd, ui.Key3},
		"CmdOrCtrl+NumSub":  {ui.Cmd, ui.KeyMinus},
	} {
		mods, key, ok := windowKey(raw)
		if !ok || mods != want.mods || key != want.key {
			t.Errorf("windowKey(%q) = %v %v %v", raw, mods, key, ok)
		}
	}
	for _, raw := range []string{"CmdOrCtrl+", "CmdOrCtrl+CapsLock", "CmdOrCtrl+F13", "CmdOrCtrl+Plus"} {
		if _, _, ok := windowKey(raw); ok {
			t.Errorf("%q has no window key: the menu's alone", raw)
		}
	}

	h := newTestApp(t, &testAPI{}, true)
	h.waitReady(t)
	// The recorder takes the keypad's 3 and F13 (the menu's), and refuses CapsLock.
	h.a.keys.recording = "today"
	h.a.saveRecordedShortcut("CmdOrCtrl+F13")
	if got := h.a.shortcut("today"); got != "CmdOrCtrl+F13" {
		t.Errorf("F13 saved as %q", got)
	}
	h.a.keys.recording = "today"
	h.a.saveRecordedShortcut("CmdOrCtrl+Num3")
	if got := h.a.shortcut("today"); got != "CmdOrCtrl+Num3" {
		t.Errorf("keypad 3 saved as %q", got)
	}
	h.a.keys.recording = "today"
	h.a.saveRecordedShortcut("CmdOrCtrl+CapsLock")
	if got := h.a.shortcut("today"); got != "CmdOrCtrl+Num3" || h.a.keys.problem == nil || shortcutErrorText(h.a.keys.problem) != locales.ShortcutsUnsupported() {
		t.Errorf("CapsLock: kept %q, problem %v", got, h.a.keys.problem)
	}
	for _, raw := range []string{"CmdOrCtrl+NumLock", "CmdOrCtrl+ScrollLock", "CmdOrCtrl+NumAdd", "CmdOrCtrl+NumMult"} {
		if !shortcutDead(raw) {
			t.Errorf("%q answers nowhere: the recorder refuses it", raw)
		}
	}
	for _, raw := range []string{"CmdOrCtrl+Plus", "CmdOrCtrl+F24", "CmdOrCtrl+PrintScreen", "CmdOrCtrl+NumDec", "CmdOrCtrl+Num0"} {
		if shortcutDead(raw) {
			t.Errorf("%q answers in the window or the menu: the recorder takes it", raw)
		}
	}
	h.a.keys.values = map[string]string{"highlights": "CmdOrCtrl+Shift+1"}
	tt := ui.NewTester(h.a.mainView, 1120, 760)
	tt.Frame()
	h.a.newTask()
	tt.Frame()
	tt.Key(ui.Cmd, ui.Key1)
	tt.Frame()
	if h.a.sel == selHighlights {
		t.Fatal("⌘1 still opens 要事 after the owner moved it")
	}
	tt.Key(ui.Cmd|ui.Shift, ui.Key1)
	tt.Frame()
	if h.a.sel != selHighlights {
		t.Fatalf("⌘⇧1 did not open 要事: %q", h.a.sel)
	}
	if !tt.HasText(shortcutSymbols("CmdOrCtrl+Shift+1")) || tt.HasText("⌘1") {
		t.Error("the column's 要事 still shows ⌘1")
	}
	h.a.keys.values = map[string]string{"highlights": "CmdOrCtrl+Shift+1"}
	tt.Key(ui.Cmd, ui.Key2) // 今天 keeps its default
	tt.Frame()
	if h.a.sel != selToday {
		t.Fatalf("⌘2 did not open 今天: %q", h.a.sel)
	}
}

func TestWindowsShortcutLabelsAndPrimaryKeys(t *testing.T) {
	for _, tc := range []struct {
		raw, windows, mac string
	}{
		{"CmdOrCtrl+N", "Ctrl+N", "⌘N"},
		{"CmdOrCtrl+1", "Ctrl+1", "⌘1"},
		{"CmdOrCtrl+Shift+W", "Ctrl+Shift+W", "⌘⇧W"},
		{"Ctrl+Alt+G", "Ctrl+Alt+G", "⌃⌥G"},
	} {
		if got := shortcutSymbolsFor(tc.raw, "windows"); got != tc.windows {
			t.Errorf("Windows %s displays %q, want %q", tc.raw, got, tc.windows)
		}
		if runtime.GOOS == "darwin" && shortcutSymbolsFor(tc.raw, "darwin") != tc.mac {
			t.Errorf("Mac %s does not display %q", tc.raw, tc.mac)
		}
	}
	for raw, want := range map[string]ui.Key{"CmdOrCtrl+N": ui.KeyN, "CmdOrCtrl+1": ui.Key1} {
		mods, key, ok := windowKey(raw)
		if !ok || key != want || mods != ui.Cmd || (runtime.GOOS == "windows" && mods != ui.Ctrl) {
			t.Errorf("%s binds %v + %v, ok=%v", raw, mods, key, ok)
		}
	}
	if runtime.GOOS == "windows" {
		if _, err := validShortcuts(map[string]string{"search": "Ctrl+N"}); err == nil {
			t.Error("Ctrl+N would duplicate the existing CmdOrCtrl+N")
		}
	}
}
