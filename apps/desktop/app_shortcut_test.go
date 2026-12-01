package main

import (
	"bytes"
	"errors"
	"log/slog"
	"slices"
	"strings"
	"testing"

	"github.com/egoist/mygo/i18n"
)

// mygo's internal/fake is private to its module. Keep this backend at the
// registration boundary; no OS shortcuts or windows are touched by tests.
type shortcutBackend struct {
	handlers map[string]func()
	err      error
}

func (b *shortcutBackend) Register(key string, fn func()) error {
	if b.err != nil {
		return b.err
	}
	b.handlers[key] = fn
	return nil
}

func (b *shortcutBackend) PressHotkey(key string) {
	if fn := b.handlers[key]; fn != nil {
		fn()
	}
}

type shortcutWindow struct {
	visible, minimized, focused bool
	calls                       []string
}

func (w *shortcutWindow) Show()    { w.visible = true; w.calls = append(w.calls, "show") }
func (w *shortcutWindow) Restore() { w.minimized = false; w.calls = append(w.calls, "restore") }
func (w *shortcutWindow) Focus()   { w.focused = true; w.calls = append(w.calls, "focus") }

func TestMainGlobalShortcut(t *testing.T) {
	for _, state := range []string{"hidden", "minimized", "behind another app"} {
		t.Run(state, func(t *testing.T) {
			win := &shortcutWindow{visible: state != "hidden", minimized: state == "minimized"}
			backend := &shortcutBackend{handlers: map[string]func(){}}
			var logs bytes.Buffer
			registerMainShortcut(backend.Register, "Ctrl+Alt+H", func() { focusMainWindow(win) }, slog.New(slog.NewTextHandler(&logs, nil)))
			if len(backend.handlers) != 1 || backend.handlers["Ctrl+Alt+H"] == nil {
				t.Fatalf("wrong global binding: %v", backend.handlers)
			}
			for _, key := range []string{"CmdOrCtrl+0", "H", "Ctrl+H", "Alt+H"} {
				backend.PressHotkey(key)
			}
			if len(win.calls) != 0 {
				t.Fatal("unregistered key opened the window")
			}
			backend.PressHotkey("Ctrl+Alt+H")
			if !win.visible || win.minimized || !win.focused || !slices.Equal(win.calls, []string{"show", "restore", "focus"}) {
				t.Fatalf("window not brought forward: %+v", win)
			}
			backend.PressHotkey("Ctrl+Alt+H")
			if len(win.calls) != 6 || logs.Len() != 0 {
				t.Fatalf("repeated shortcut failed or success logged: %+v %s", win, &logs)
			}
		})
	}
}

func TestMainGlobalShortcutRegistrationFailure(t *testing.T) {
	backend := &shortcutBackend{handlers: map[string]func(){}, err: errors.New("occupied: private-backend-detail")}
	var logs bytes.Buffer
	opened := 0
	open := func() { opened++ }
	registerMainShortcut(backend.Register, "Ctrl+Alt+H", open, slog.New(slog.NewTextHandler(&logs, nil)))
	backend.PressHotkey("Ctrl+Alt+H")
	if opened != 0 || len(backend.handlers) != 0 {
		t.Fatal("failed registration must not open a window")
	}
	line := logs.String()
	if strings.Count(line, "\n") != 1 || !strings.Contains(line, `msg="global shortcut registration failed"`) || strings.Contains(line, "private-backend-detail") {
		t.Fatalf("want one fixed, safe log line: %q", line)
	}
}

func TestMainGlobalShortcutMenuHint(t *testing.T) {
	defer i18n.SetLocaleFunc(func() string { return "" })
	for lang, label := range map[string]string{
		"zh-Hans": "打开 Heya（全局快捷键：⌥A）",
		"en":      "Open Heya (Global: ⌥A)",
	} {
		i18n.SetLocaleFunc(func() string { return lang })
		items := (&App{}).menuItems(false)[1].Submenu
		found := false
		for _, item := range items {
			if item.Accelerator == "CmdOrCtrl+0" {
				found = true
				if item.Label != label {
					t.Fatalf("%s: global key hint: got %q, want %q", lang, item.Label, label)
				}
			}
		}
		if !found {
			t.Fatalf("%s: existing menu shortcut changed", lang)
		}
	}
}
