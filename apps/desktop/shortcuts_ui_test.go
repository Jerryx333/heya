package main

import (
	"testing"

	"github.com/egoist/mygo/ui"
	"heya/apps/desktop/locales"
)

func TestShortcutRecorderPhysicalKeys(t *testing.T) {
	for _, item := range []struct {
		event ui.InputEvent
		key   string
	}{
		{ui.InputEvent{Key: ui.Key0, Code: ui.CodeNumpad0}, "Num0"},
		{ui.InputEvent{Code: ui.CodeNumpadAdd}, "NumAdd"},
		{ui.InputEvent{Code: ui.CodeF24}, "F24"},
		{ui.InputEvent{Code: ui.CodeCapsLock}, "CapsLock"},
		{ui.InputEvent{Key: ui.KeyUnknown, PhysicalKey: ui.KeyK}, "K"},
		{ui.InputEvent{Code: ui.CodeShiftLeft}, ""},
	} {
		if got := shortcutInputKey(item.event); got != item.key {
			t.Fatalf("%+v: %q, want %q", item.event, got, item.key)
		}
	}
}

func TestShortcutSettingsRecordingAndReset(t *testing.T) {
	h := newTestApp(t, &testAPI{}, true)
	h.waitReady(t)
	a := h.a
	a.selectSettings()
	a.settingsTab = tabAppearance
	items := a.menuItems(false)[1].Submenu
	tt := ui.NewTester(a.settingsView, 1000, 1200)
	tt.Frame()
	mustLabel(t, tt, locales.ShortcutsTitle())
	scrollTo(tt, locales.ShortcutsChangeButton())
	tt.Frame()
	mustClick(t, tt, locales.ShortcutsChangeButton())
	tt.Frame()
	change := locales.ShortcutsChangeItem(shortcutName("newTask"))
	mustClick(t, tt, change)
	tt.Frame()
	mustLabel(t, tt, locales.ShortcutsRecording())
	if items[0].Accelerator != "" {
		t.Fatal("menu can intercept recorded keys")
	}
	tt.Key(ui.Super|ui.Shift, ui.KeyN)
	tt.Frame()
	if a.shortcut("newTask") != "CmdOrCtrl+Shift+N" || items[0].Accelerator != "CmdOrCtrl+Shift+N" || a.keys.recording != "" {
		t.Fatal("key not saved and applied")
	}
	mustClick(t, tt, change)
	tt.Frame()
	tt.Key(ui.Super, ui.KeyJ)
	tt.Frame()
	mustLabel(t, tt, locales.ShortcutsDuplicate(shortcutName("nextNeeds")))
	if a.shortcut("newTask") != "CmdOrCtrl+Shift+N" {
		t.Fatal("duplicate was saved")
	}
	mustClick(t, tt, change)
	tt.Frame()
	tt.Key(0, ui.KeyQ)
	tt.Frame()
	mustLabel(t, tt, locales.ShortcutsNeedModifier())
	mustClick(t, tt, change)
	tt.Frame()
	tt.Key(0, ui.KeyEscape)
	tt.Frame()
	if a.keys.recording != "" || !a.settingsOpen || items[0].Accelerator == "" {
		t.Fatal("Esc should cancel recording and restore menu, leaving Settings open")
	}
	mustClick(t, tt, locales.ShortcutsResetItem(shortcutName("newTask")))
	tt.Frame()
	if a.shortcut("newTask") != "CmdOrCtrl+N" {
		t.Fatal("row reset failed")
	}
	// Native macOS sends an edit command for these keys, not KeyDown.
	mustClick(t, tt, change)
	tt.Frame()
	tt.Command("copy")
	tt.Frame()
	// ⌘C is one macOS keeps: the recorder catches it and says so.
	if a.shortcut("newTask") != "CmdOrCtrl+N" || shortcutErrorText(a.keys.problem) != locales.ShortcutsReserved() {
		t.Fatal("Edit-menu key was swallowed while recording, or taken though macOS keeps it")
	}
	if err := a.setShortcut("search", "Cmd+Shift+K"); err != nil {
		t.Fatal(err)
	}
	tt.Frame()
	scrollTo(tt, locales.ShortcutsResetAll())
	tt.Frame()
	mustClick(t, tt, locales.ShortcutsResetAll())
	tt.Frame()
	if len(a.keys.values) != 0 {
		t.Fatal("reset all failed")
	}
	mustClick(t, tt, change)
	tt.Frame()
	a.closeSettings()
	if a.keys.recording != "" || items[0].Accelerator == "" {
		t.Fatal("closing Settings left shortcuts suspended")
	}
}

func TestShortcutSettingsOccupiedAndGlobalModifiers(t *testing.T) {
	h := newTestApp(t, &testAPI{}, true)
	h.waitReady(t)
	a := h.a
	backend := &mutableShortcutBackend{active: map[string]func(){}, fail: "Ctrl+Alt+X"}
	a.startMainShortcut(backend.register, backend.unregister)
	a.selectSettings()
	a.settingsTab = tabAppearance
	tt := ui.NewTester(a.settingsView, 1000, 1200)
	tt.Frame()
	scrollTo(tt, locales.ShortcutsChangeButton())
	tt.Frame()
	mustClick(t, tt, locales.ShortcutsChangeButton())
	tt.Frame()
	change := locales.ShortcutsChangeItem(shortcutName("globalOpenHeya"))
	scrollTo(tt, change)
	tt.Frame()
	mustClick(t, tt, change)
	tt.Frame()
	tt.Key(ui.Shift, ui.KeyX)
	tt.Frame()
	mustLabel(t, tt, locales.ShortcutsNeedModifier())
	mustClick(t, tt, change)
	tt.Frame()
	tt.Key(ui.Ctrl|ui.Alt, ui.KeyX)
	tt.Frame()
	mustLabel(t, tt, locales.ShortcutsOccupied())
	if a.shortcut("globalOpenHeya") != "Alt+A" || backend.active["Alt+A"] == nil {
		t.Fatal("UI lost original hotkey")
	}
	// Its own global binding is delivered by the OS callback, not the
	// focused view. It must record/check that combination, never open Main.
	scrollTo(tt, locales.ShortcutsChangeItem(shortcutName("search")))
	tt.Frame()
	mustClick(t, tt, locales.ShortcutsChangeItem(shortcutName("search")))
	tt.Frame()
	backend.active["Alt+A"]()
	tt.Frame()
	mustLabel(t, tt, locales.ShortcutsDuplicate(shortcutName("globalOpenHeya")))
}
