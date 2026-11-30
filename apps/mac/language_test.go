package main

import (
	"encoding/json"
	"os"
	"strings"
	"testing"

	"github.com/egoist/mygo/i18n"
	"github.com/egoist/mygo/ui"
)

// showLanguage makes the catalogs and tt say tag for the rest of the test,
// as mygo.App.SetLocale does in the app; the source language after it.
func showLanguage(t *testing.T, tt *ui.Tester, tag string) {
	t.Helper()
	i18n.SetLocaleFunc(func() string { return tag })
	t.Cleanup(func() { i18n.SetLocaleFunc(func() string { return "" }) })
	tt.SetLocale(tag)
	tt.Frame()
}

// Settings lists following macOS, 简体中文 and English; a pick shows at once,
// is kept for the next start, and following macOS forgets it.
func TestLanguageIsPickedAndKept(t *testing.T) {
	h := newTestApp(t, &testAPI{}, true)
	var shown []string
	h.a.setLocale = func(tag string) { shown = append(shown, tag) }
	h.waitReady(t)
	tt := h.settings(t)
	h.a.settingsTab = tabAppearance
	h.a.selectSettings()
	tt.Frame()
	for _, name := range []string{"AI", "语言", "跟随 macOS", "简体中文", "English"} {
		mustLabel(t, tt, name)
	}
	if len(shown) != 0 {
		t.Fatalf("no file should follow macOS without forcing: %v", shown)
	}
	mustClick(t, tt, "English")
	tt.Frame()
	if h.a.language != "en" || len(shown) != 1 || shown[0] != "en" {
		t.Fatalf("English not shown: %q %v", h.a.language, shown)
	}
	if data, err := os.ReadFile(h.a.languageFile); err != nil || strings.TrimSpace(string(data)) != "en" {
		t.Fatalf("not kept: %q %v", data, err)
	}

	// What mygo does next: the catalogs and the window say English.
	showLanguage(t, tt, "en")
	for _, name := range []string{"AI", "Language", "Follow macOS", "简体中文", "English", "Always English."} {
		mustLabel(t, tt, name)
	}
	if file := h.a.menuItems(false)[1]; file.Label != "File" || file.Submenu[0].Label != "New Task" {
		t.Fatalf("menu not in English: %q %q", file.Label, file.Submenu[0].Label)
	}

	// The next start shows it again.
	shown = nil
	h.a.loadLanguage()
	if h.a.language != "en" || len(shown) != 1 || shown[0] != "en" {
		t.Fatalf("next start: %q %v", h.a.language, shown)
	}
	mustClick(t, tt, "Follow macOS")
	tt.Frame()
	if h.a.language != "" || shown[len(shown)-1] != "" {
		t.Fatalf("macOS not followed: %q %v", h.a.language, shown)
	}
	if _, err := os.Stat(h.a.languageFile); !os.IsNotExist(err) {
		t.Fatalf("the choice should be forgotten: %v", err)
	}

	// A language this build does not know follows macOS.
	if err := os.WriteFile(h.a.languageFile, []byte("tlh\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	shown = nil
	h.a.loadLanguage()
	if h.a.language != "" || len(shown) != 0 {
		t.Fatalf("unknown language: %q %v", h.a.language, shown)
	}
}

// Every message is written in every language: mygo only warns of a missing
// translation and says the source's, which would mix the languages again.
func TestCatalogsSayEveryMessageInEveryLanguage(t *testing.T) {
	keys := func(name string) map[string]bool {
		data, err := os.ReadFile("locales/" + name)
		if err != nil {
			t.Fatal(err)
		}
		var messages map[string]any
		if err := json.Unmarshal(data, &messages); err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		out := map[string]bool{}
		for key, value := range messages {
			if strings.HasPrefix(key, "@") {
				continue
			}
			if text, _ := value.(string); strings.TrimSpace(text) == "" {
				t.Errorf("%s: %s says nothing", name, key)
			}
			out[key] = true
		}
		return out
	}
	source, english := keys("zh-Hans.json"), keys("en.json")
	for key := range source {
		if !english[key] {
			t.Errorf("en.json lacks %s", key)
		}
	}
	for key := range english {
		if !source[key] {
			t.Errorf("zh-Hans.json lacks %s", key)
		}
	}
}
