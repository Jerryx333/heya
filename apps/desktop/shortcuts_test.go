package main

import (
	"bytes"
	"errors"
	"log/slog"
	"maps"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

func TestShortcutValidation(t *testing.T) {
	var defaults []string
	for _, item := range shortcutDefaults {
		defaults = append(defaults, item.key)
	}
	if !reflect.DeepEqual(defaults, []string{"CmdOrCtrl+N", "CmdOrCtrl+J", "CmdOrCtrl+1", "CmdOrCtrl+2", "CmdOrCtrl+E", "CmdOrCtrl+0", "CmdOrCtrl+K", "CmdOrCtrl+F", "CmdOrCtrl+,", "Alt+A"}) {
		t.Fatal("original defaults changed", defaults)
	}
	for _, input := range []string{"Cmd+Shift+K", "commandorcontrol+shift+k", "SHIFT+Meta+K"} {
		got, err := validShortcuts(map[string]string{"search": input})
		if err != nil || got["search"] != "CmdOrCtrl+Shift+K" {
			t.Fatalf("%s: %v %v", input, got, err)
		}
	}
	for _, value := range []map[string]string{
		{"search": "Super+n"}, {"newTask": "Alt+A"}, {"search": "Shift+K"},
		{"globalOpenHeya": "Shift+H"}, {"globalOpenHeya": "H"},
		{"search": "Cmd+NotAKey"}, {"search": "Cmd++K"}, {"search": "Cmd+\nK"},
		{"search": ""}, {"unknown": "Cmd+K"},
	} {
		if _, err := validShortcuts(value); err == nil {
			t.Fatalf("accepted %v", value)
		}
	}
	// One of ⌘ ⌃ ⌥ is enough now, menu or global.
	for _, value := range []map[string]string{{"search": "Alt+K"}, {"globalOpenHeya": "Ctrl+X"}, {"newTask": "Ctrl+Alt+H"}} {
		if _, err := validShortcuts(value); err != nil {
			t.Fatalf("refused %v: %v", value, err)
		}
	}
	for _, raw := range []string{"Cmd++", "Ctrl+Alt+F24", "Option+Shift+Space", "Cmd+Num9", "Cmd+Return"} {
		if _, _, err := parseShortcut(raw); err != nil {
			t.Fatalf("rejected mygo key %q", raw)
		}
	}
}

func TestShortcutsFilesAndFallback(t *testing.T) {
	var logs bytes.Buffer
	a := &App{log: slog.New(slog.NewTextHandler(&logs, nil))}
	a.keys.file = filepath.Join(t.TempDir(), "shortcuts.json")
	a.loadShortcuts()
	if a.shortcut("globalOpenHeya") != "Alt+A" || strings.Count(logs.String(), "\n") != 1 {
		t.Fatal("missing file did not fall back once")
	}
	if err := a.setShortcut("search", "Cmd+Shift+K"); err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(a.keys.file)
	if err != nil || strings.TrimSpace(string(data)) != `{"search":"CmdOrCtrl+Shift+K"}` {
		t.Fatalf("overrides only: %s %v", data, err)
	}
	b := &App{}
	b.keys.file = a.keys.file
	b.loadShortcuts()
	if b.shortcut("search") != "CmdOrCtrl+Shift+K" {
		t.Fatal("not persisted")
	}
	for _, data := range []string{`null`, `[]`, `{"search":2}`, `{"search":null}`, `{"search":"Cmd+N"}`, `{"search":"private-bad-value"}`, `{"search":"Cmd+Shift+K","oops":"Cmd+Q"}`} {
		if err := os.WriteFile(a.keys.file, []byte(data), 0o600); err != nil {
			t.Fatal(err)
		}
		logs.Reset()
		a.loadShortcuts()
		if a.shortcut("search") != "CmdOrCtrl+K" || strings.Count(logs.String(), "\n") != 1 || strings.Contains(logs.String(), "private-bad-value") {
			t.Fatalf("unsafe fallback: %s", &logs)
		}
	}
	if err := a.applyShortcuts(map[string]string{}, true); err != nil {
		t.Fatal(err)
	}
	data, _ = os.ReadFile(a.keys.file)
	if strings.TrimSpace(string(data)) != "{}" {
		t.Fatalf("defaults were saved: %s", data)
	}
}

type mutableShortcutBackend struct {
	active map[string]func()
	calls  []string
	fail   string
}

func (b *mutableShortcutBackend) register(key string, fn func()) error {
	b.calls = append(b.calls, "register:"+key)
	if key == b.fail {
		return errors.New("private OS error")
	}
	b.active[key] = fn
	return nil
}

func (b *mutableShortcutBackend) unregister(key string) {
	b.calls = append(b.calls, "unregister:"+key)
	delete(b.active, key)
}

func TestShortcutRuntimeAndRollback(t *testing.T) {
	a := &App{}
	a.keys.file = filepath.Join(t.TempDir(), "shortcuts.json")
	backend := &mutableShortcutBackend{active: map[string]func(){}}
	a.startMainShortcut(backend.register, backend.unregister)
	items := a.menuItems(false)[1].Submenu
	if err := a.setShortcut("newTask", "Cmd+Shift+N"); err != nil {
		t.Fatal(err)
	}
	if items[0].Accelerator != "CmdOrCtrl+Shift+N" {
		t.Fatal("live menu did not change")
	}
	backend.calls = nil
	if err := a.setShortcut("globalOpenHeya", "Ctrl+Alt+G"); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(backend.calls, []string{"unregister:Alt+A", "register:Ctrl+Alt+G"}) {
		t.Fatal(backend.calls)
	}
	if !strings.Contains(items[5].Label, "⌃⌥G") { // ⌘2 came in before it
		t.Fatal("global hint stale")
	}
	// Locale changes rebuild menuItems; new objects must keep the overrides.
	items = a.menuItems(false)[1].Submenu
	if items[0].Accelerator != "CmdOrCtrl+Shift+N" || !strings.Contains(items[5].Label, "⌃⌥G") {
		t.Fatal("rebuilding menu lost overrides")
	}
	before, _ := os.ReadFile(a.keys.file)
	backend.fail, backend.calls = "Ctrl+Alt+X", nil
	if err := a.setShortcut("globalOpenHeya", backend.fail); err == nil {
		t.Fatal("occupied key accepted")
	}
	after, _ := os.ReadFile(a.keys.file)
	if !bytes.Equal(before, after) || a.shortcut("globalOpenHeya") != "Ctrl+Alt+G" || backend.active["Ctrl+Alt+G"] == nil {
		t.Fatal("failed registration lost old key or file")
	}
	if !reflect.DeepEqual(backend.calls, []string{"unregister:Ctrl+Alt+G", "register:Ctrl+Alt+X", "register:Ctrl+Alt+G"}) {
		t.Fatal(backend.calls)
	}
	// A disk error after the OS accepted a key also restores the old binding.
	a.keys.file = t.TempDir()
	if err := a.setShortcut("globalOpenHeya", "Ctrl+Alt+Y"); err == nil {
		t.Fatal("write error ignored")
	}
	if backend.active["Ctrl+Alt+G"] == nil || len(backend.active) != 1 || a.shortcut("globalOpenHeya") != "Ctrl+Alt+G" {
		t.Fatal("write rollback failed")
	}
}

func TestShortcutStartsWithSavedGlobalKey(t *testing.T) {
	a := &App{}
	a.keys.file = filepath.Join(t.TempDir(), "shortcuts.json")
	if err := writeShortcuts(a.keys.file, map[string]string{"globalOpenHeya": "Ctrl+Alt+G"}); err != nil {
		t.Fatal(err)
	}
	a.loadShortcuts()
	backend := &mutableShortcutBackend{active: map[string]func(){}}
	a.startMainShortcut(backend.register, backend.unregister)
	if backend.active["Ctrl+Alt+G"] == nil || backend.active["Alt+A"] != nil {
		t.Fatal("startup ignored saved global key")
	}
}

func TestShortcutLocalRefresh(t *testing.T) {
	h := newTestApp(t, &testAPI{}, true)
	h.waitReady(t)
	a := h.a
	backend := &mutableShortcutBackend{active: map[string]func(){}}
	a.startMainShortcut(backend.register, backend.unregister)
	oldStamp := a.localSettingsStamp()
	if err := writeShortcuts(a.keys.file, map[string]string{"search": "CmdOrCtrl+Shift+K", "globalOpenHeya": "Ctrl+Alt+G"}); err != nil {
		t.Fatal(err)
	}
	if a.localSettingsStamp() == oldStamp {
		t.Fatal("watch omitted shortcuts file")
	}
	a.reloadLocalSettings()
	if a.shortcut("search") != "CmdOrCtrl+Shift+K" || backend.active["Ctrl+Alt+G"] == nil {
		t.Fatal("CLI file not applied")
	}
	old := maps.Clone(a.keys.values)
	backend.fail = "Ctrl+Alt+X"
	if err := writeShortcuts(a.keys.file, map[string]string{"globalOpenHeya": backend.fail}); err != nil {
		t.Fatal(err)
	}
	a.reloadLocalSettings()
	data, _ := os.ReadFile(a.keys.file)
	stored, err := decodeShortcuts(data)
	if err != nil || !maps.Equal(stored, old) || !maps.Equal(a.keys.values, old) || backend.active["Ctrl+Alt+G"] == nil || a.keys.problem == nil {
		t.Fatal("failed CLI registration not restored and reported")
	}
	if err := os.Remove(a.keys.file); err != nil {
		t.Fatal(err)
	}
	a.reloadLocalSettings()
	if a.shortcut("search") != "CmdOrCtrl+K" || backend.active["Alt+A"] == nil {
		t.Fatal("deleting preference did not reset live keys")
	}
}

//  review: macOS's own keys are refused, a non-ASCII key is refused as
// mac-shortcuts.ts refuses it, and a save picks up a change the CLI wrote
// between polls instead of writing it away.
func TestShortcutReservedASCIIAndFreshSave(t *testing.T) {
	for _, value := range []map[string]string{
		{"newTask": "Cmd+Q"}, {"search": "Cmd+W"}, {"search": "Cmd+H"}, {"search": "Cmd+Alt+H"},
		{"search": "Cmd+M"}, {"search": "Cmd+C"}, {"search": "Cmd+V"}, {"search": "Cmd+Shift+Z"},
		{"search": "Cmd+Space"}, {"search": "Cmd+Tab"}, {"search": "Cmd+`"},
	} {
		_, err := validShortcuts(value)
		var problem *shortcutProblem
		if !errors.As(err, &problem) || problem.kind != "reserved" {
			t.Fatalf("%v: want reserved, got %v", value, err)
		}
	}
	if shortcutErrorText(&shortcutProblem{kind: "reserved"}) == shortcutErrorText(&shortcutProblem{kind: "invalid"}) {
		t.Fatal("reserved needs its own words")
	}
	for _, raw := range []string{"Cmd+İ", "Cmd+é", "Cmd+中"} {
		if _, _, err := parseShortcut(raw); err == nil {
			t.Fatalf("accepted non-ASCII key %q", raw)
		}
	}
	a := &App{log: slog.New(slog.NewTextHandler(&bytes.Buffer{}, nil))}
	a.keys.file = filepath.Join(t.TempDir(), "shortcuts.json")
	a.loadShortcuts()
	if err := os.WriteFile(a.keys.file, []byte(`{"search":"CmdOrCtrl+P"}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := a.setShortcut("newTask", "Cmd+Shift+T"); err != nil {
		t.Fatal(err)
	}
	data, _ := os.ReadFile(a.keys.file)
	got, err := decodeShortcuts(data)
	if err != nil || !maps.Equal(got, map[string]string{"search": "CmdOrCtrl+P", "newTask": "CmdOrCtrl+Shift+T"}) {
		t.Fatalf("CLI change lost: %s %v", data, err)
	}
}

// The global shortcut toggles: with Heya in front it
// hides Heya instead of opening the main window again.
func TestGlobalShortcutHidesWhenInFront(t *testing.T) {
	hidden := 0
	a := &App{front: true, hideHeya: func() { hidden++ }}
	a.shortcutOpenMain()
	if hidden != 1 {
		t.Fatalf("in front: want one hide, got %d", hidden)
	}
	a.keys.recording = "search"
	a.keys.file = filepath.Join(t.TempDir(), "shortcuts.json")
	a.log = slog.New(slog.NewTextHandler(&bytes.Buffer{}, nil))
	a.shortcutOpenMain()
	if hidden != 1 {
		t.Fatal("while recording a key the shortcut must not hide Heya")
	}
}
