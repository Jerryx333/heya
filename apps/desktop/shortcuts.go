package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"heya/apps/desktop/internal/flavor"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"
)

//,. Keep the existing defaults; mac-shortcuts.ts uses the
// same Mac accelerator grammar. mygo's parser is internal to its module.
var shortcutDefaults = []struct{ id, key string }{
	{"newTask", "CmdOrCtrl+N"}, {"nextNeeds", "CmdOrCtrl+J"},
	{"highlights", "CmdOrCtrl+1"}, {"today", "CmdOrCtrl+2"}, {"english", "CmdOrCtrl+E"},
	{"openHeya", "CmdOrCtrl+0"}, {"search", "CmdOrCtrl+K"},
	{"findInConversation", "CmdOrCtrl+F"}, {"settings", "CmdOrCtrl+,"},
	{"globalOpenHeya", "Alt+A"},
}

// macOS keeps these for every app (quit, close, hide, minimize, editing,
// switching); taking one would break it in Heya. mac-shortcuts.ts has the same list.
var shortcutReserved = map[string]bool{
	"CmdOrCtrl+Q": true, "CmdOrCtrl+W": true, "CmdOrCtrl+H": true, "CmdOrCtrl+Alt+H": true,
	"CmdOrCtrl+M": true, "CmdOrCtrl+C": true, "CmdOrCtrl+V": true, "CmdOrCtrl+X": true,
	"CmdOrCtrl+A": true, "CmdOrCtrl+Z": true, "CmdOrCtrl+Shift+Z": true,
	"CmdOrCtrl+Tab": true, "CmdOrCtrl+Space": true, "CmdOrCtrl+`": true,
}

type shortcutProblem struct{ kind, other string }

func (e *shortcutProblem) Error() string { return e.kind }

func shortcutDefault(id string) string {
	for _, item := range shortcutDefaults {
		if item.id == id {
			return item.key
		}
	}
	return ""
}

func shortcutValue(values map[string]string, id string) string {
	if key := values[id]; key != "" {
		return key
	}
	return shortcutDefault(id)
}

// Parse the aliases accepted by mygo on darwin, then emit one spelling so
// Cmd, Command, Meta and CmdOrCtrl cannot evade the duplicate check.
func parseShortcut(raw string) (string, uint8, error) {
	bad := func() (string, uint8, error) { return "", 0, &shortcutProblem{kind: "invalid"} }
	if !utf8.ValidString(raw) {
		return bad()
	}
	for _, r := range raw {
		if unicode.IsControl(r) || unicode.Is(unicode.Cf, r) {
			return bad()
		}
	}
	parts := strings.Split(raw, "+")
	if strings.HasSuffix(raw, "++") {
		parts = append(parts[:len(parts)-2], "+")
	}
	if raw == "+" {
		parts = []string{"+"}
	}
	var mods uint8
	for _, part := range parts[:len(parts)-1] {
		switch strings.ToLower(strings.TrimSpace(part)) {
		case "command", "cmd", "super", "meta", "win", "commandorcontrol", "cmdorctrl":
			mods |= 1
		case "control", "ctrl":
			mods |= 2
		case "alt", "option", "altgr":
			mods |= 4
		case "shift":
			mods |= 8
		default:
			return bad()
		}
	}
	if runtime.GOOS == "windows" && mods&2 != 0 {
		mods = (mods &^ 2) | 1
	}
	key := strings.TrimSpace(parts[len(parts)-1])
	lower := strings.ToLower(key)
	if utf8.RuneCountInString(key) == 1 {
		// One printable ASCII character, as mac-shortcuts.ts takes: case
		// mapping of other letters is not one rune to one rune (İ → i̇).
		if key[0] <= ' ' || key[0] >= 127 {
			return bad()
		}
		key = strings.ToUpper(key)
	} else {
		key = ""
		for _, name := range strings.Fields("Space Tab CapsLock NumLock ScrollLock Backspace Delete Insert Enter Up Down Left Right Home End PageUp PageDown Escape VolumeUp VolumeDown VolumeMute MediaNextTrack MediaPreviousTrack MediaStop MediaPlayPause PrintScreen NumDec NumAdd NumSub NumMult NumDiv") {
			if strings.ToLower(name) == lower {
				key = name
				break
			}
		}
		if alias := map[string]string{"plus": "+", "del": "Delete", "ins": "Insert", "return": "Enter", "esc": "Escape"}[lower]; alias != "" {
			key = alias
		}
		if strings.HasPrefix(lower, "f") {
			if n, err := strconv.Atoi(lower[1:]); err == nil && n >= 1 && n <= 24 && strconv.Itoa(n) == lower[1:] {
				key = fmt.Sprintf("F%d", n)
			}
		}
		if len(lower) == 4 && strings.HasPrefix(lower, "num") && lower[3] >= '0' && lower[3] <= '9' {
			key = "Num" + lower[3:]
		}
	}
	if key == "" {
		return bad()
	}
	if key == "+" {
		key = "Plus"
	}
	var result []string
	for i, name := range []string{"CmdOrCtrl", "Ctrl", "Alt", "Shift"} {
		if mods&(1<<i) != 0 {
			result = append(result, name)
		}
	}
	return strings.Join(append(result, key), "+"), mods, nil
}

// Validate the complete effective set, including defaults of omitted items.
// Unknown IDs or any bad entry invalidate the whole file, never a partial set.
func validShortcuts(values map[string]string) (map[string]string, error) {
	for id := range values {
		if shortcutDefault(id) == "" {
			return nil, &shortcutProblem{kind: "invalid"}
		}
	}
	result, seen := map[string]string{}, map[string]string{}
	for _, item := range shortcutDefaults {
		raw := shortcutValue(values, item.id)
		if value, ok := values[item.id]; ok && value == "" {
			return nil, &shortcutProblem{kind: "invalid"}
		}
		key, mods, err := parseShortcut(raw)
		if err != nil {
			return nil, err
		}
		// Any of ⌘ ⌃ ⌥ will do, menu or global; ⇧
		// alone, or no modifier, would take a letter away from typing.
		if mods&7 == 0 {
			return nil, &shortcutProblem{kind: "needModifier"}
		}
		if shortcutReserved[key] {
			return nil, &shortcutProblem{kind: "reserved"}
		}
		if other := seen[key]; other != "" {
			return nil, &shortcutProblem{kind: "duplicate", other: other}
		}
		seen[key] = item.id
		if key != item.key {
			result[item.id] = key
		}
	}
	return result, nil
}

func decodeShortcuts(data []byte) (map[string]string, error) {
	var values map[string]string
	if err := json.Unmarshal(data, &values); err != nil || values == nil {
		return nil, &shortcutProblem{kind: "invalid"}
	}
	yieldNewDefaults(values)
	return validShortcuts(values)
}

// yieldNewDefaults: 今天's ⌘2 came after a file could give ⌘2 to something
// else ( 第 1 批); then 今天 takes the first free of ⌘⌥2, ⌘⇧2, ⌘⌥⇧2 and ⌃⌥2 rather
// than the whole file being refused. src/settings/mac-shortcuts.ts does the same.
func yieldNewDefaults(values map[string]string) {
	if _, ok := values["today"]; ok {
		return
	}
	taken := map[string]bool{}
	for _, value := range values {
		if key, _, err := parseShortcut(value); err == nil {
			taken[key] = true
		}
	}
	for _, alt := range []string{"CmdOrCtrl+2", "CmdOrCtrl+Alt+2", "CmdOrCtrl+Shift+2", "CmdOrCtrl+Alt+Shift+2", "Ctrl+Alt+2"} {
		if key, _, _ := parseShortcut(alt); !taken[key] {
			if alt != shortcutDefault("today") {
				values["today"] = alt
			}
			return
		}
	}
}

func defaultShortcutsFile() string {
	home, err := os.UserHomeDir()
	if err != nil {
		return ""
	}
	return filepath.Join(home, ".config", flavor.ConfigDir(), "shortcuts.json")
}

func writeShortcuts(path string, values map[string]string) error {
	if path == "" {
		return errors.New("shortcut storage unavailable")
	}
	data, err := json.Marshal(values)
	if err != nil {
		return err
	}
	if err = os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	file, err := os.CreateTemp(filepath.Dir(path), ".shortcuts-*")
	if err != nil {
		return err
	}
	defer os.Remove(file.Name())
	_, err = file.Write(append(data, '\n'))
	closeErr := file.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	return os.Rename(file.Name(), path)
}
