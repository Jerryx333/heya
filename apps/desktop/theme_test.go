package main

import (
	"math"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"heya/apps/desktop/internal/pages/appearance"
	"heya/apps/desktop/internal/report"

	"heya/apps/desktop/internal/ui/kit"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/ui"
)

// TestThemeIsPickedAndKept: Settings lists every theme; picking one changes
// the colors at once and is what the next start uses.
func TestThemeIsPickedAndKept(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	h := newTestApp(t, &testAPI{}, true)
	h.waitReady(t)
	tt := h.settings(t)
	h.a.settingsTab = tabAppearance
	h.a.selectSettings()
	tt.Frame()
	for _, theme := range kit.Themes {
		mustLabel(t, tt, theme.Name())
	}
	mustClick(t, tt, "夜紫")
	tt.Frame()
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		tt.SetDark(true)
		tt.Frame()
		saveShot(t, tt, dir+"/settings-theme.png")
	}
	if kit.Themes[kit.ActiveTheme()].Key != "orchestra" || kit.Colors(true).Accent != ui.Hex("#C5B4FF") {
		t.Fatalf("Night Violet not in use: %q", kit.Themes[kit.ActiveTheme()].Key)
	}
	if kit.Colors(false).Dark || kit.Colors(false).Accent != ui.Hex("#6142A3") {
		t.Fatal("Night Violet light palette is unavailable")
	}
	showLanguage(t, tt, "en")
	mustLabel(t, tt, "Night Violet")
	data, err := os.ReadFile(h.a.themeFile)
	if err != nil || strings.TrimSpace(string(data)) != "orchestra" {
		t.Fatalf("not kept: %q, %v", data, err)
	}
	kit.SetActiveTheme(0)
	h.a.loadTheme()
	if kit.Themes[kit.ActiveTheme()].Key != "orchestra" {
		t.Fatalf("next start uses %q", kit.Themes[kit.ActiveTheme()].Key)
	}
	if err := os.WriteFile(h.a.themeFile, []byte("gone\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	h.a.loadTheme()
	if kit.ActiveTheme() != 0 {
		t.Fatal("an unknown theme should fall back to the first")
	}
}

// TestDarkOnlyThemeKeepsHeyaDark: a dark-only theme  turns the
// windows dark even in Light, says so under Mode, and going back to another
// theme gives Mode back.
func TestDarkOnlyThemeKeepsHeyaDark(t *testing.T) {
	h := newTestApp(t, &testAPI{}, true)
	var applied []mygo.ThemeSource
	h.a.setSource = func(s mygo.ThemeSource) { applied = append(applied, s) }
	h.waitReady(t)
	tt := h.settings(t)
	h.a.settingsTab = tabAppearance
	h.a.selectSettings()
	tt.Frame()
	mustClick(t, tt, "亮色")
	tt.Frame()
	mustClick(t, tt, "紫金")
	tt.Frame()
	if kit.Themes[kit.ActiveTheme()].Key != "purplegold" || applied[len(applied)-1] != mygo.ThemeDark {
		t.Fatalf("Purple Gold should keep Heya dark: %q %v", kit.Themes[kit.ActiveTheme()].Key, applied)
	}
	if kit.Colors(false) != kit.Colors(true) {
		t.Fatal("a dark-only theme has no light look")
	}
	mustLabel(t, tt, "「紫金」配色始终是深色；换回别的配色就按这里的设置。")
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		tt.SetDark(true)
		tt.Frame()
		saveShot(t, tt, dir+"/settings-theme-darkonly.png")
	}
	kit.SetActiveTheme(0)
	h.a.loadTheme()
	if kit.Themes[kit.ActiveTheme()].Key != "purplegold" {
		t.Fatalf("next start uses %q", kit.Themes[kit.ActiveTheme()].Key)
	}
	mustClick(t, tt, "靛蓝")
	tt.Frame()
	if applied[len(applied)-1] != mygo.ThemeLight || h.a.appearance != mygo.ThemeLight {
		t.Fatalf("back to Indigo should give Light back: %v", applied)
	}
	kit.SetActiveTheme(0)
}

// TestNewThemesAreReadable: in the themes added after Warm, every text color
// is at least 4.5:1 on each ground it sits on, light and dark, and so is the
// text on the accent.
func TestNewThemesAreReadable(t *testing.T) {
	for _, theme := range kit.Themes[1:] {
		for _, p := range []kit.Palette{theme.Light, theme.Dark} {
			for name, fg := range map[string]ui.Color{"ink": p.Ink, "ink2": p.Ink2, "ink3": p.Ink3, "accent": p.Accent, "amber": p.Amber, "danger": p.Danger} {
				for bgName, bg := range map[string]ui.Color{"ground": p.Ground, "card": p.Card, "card2": p.Card2} {
					if r := contrast(fg, bg); r < 4.5 {
						t.Errorf("%s dark=%v: %s on %s is %.2f", theme.Key, p.Dark, name, bgName, r)
					}
				}
			}
			if r := contrast(p.OnAccent, p.Accent); r < 4.5 {
				t.Errorf("%s dark=%v: text on the accent is %.2f", theme.Key, p.Dark, r)
			}
		}
	}
}

func TestNightVioletContrastInInteractiveStates(t *testing.T) {
	theme := kit.Themes[kit.ThemeIndex("orchestra")]
	for _, p := range []kit.Palette{theme.Light, theme.Dark} {
		for name, ink := range map[string]ui.Color{
			"ink": p.Ink, "strong": p.InkStrong, "muted": p.Ink2, "quiet": p.Ink3,
			"accent": p.Accent, "online": p.Online, "amber": p.Amber, "danger": p.Danger,
		} {
			for state, ground := range map[string]ui.Color{
				"nav": p.Nav, "hover": p.Hover, "pressed": p.Pressed,
			} {
				if ratio := contrast(ink, ground); ratio < 4.5 {
					t.Errorf("dark=%v: %s on %s is %.2f", p.Dark, name, state, ratio)
				}
			}
		}
		if ratio := contrast(p.OnAccent, p.AccentHover); ratio < 4.5 {
			t.Errorf("dark=%v: button text on hover is %.2f", p.Dark, ratio)
		}
	}
}

// TestWarmIsReadableAndSoft: the default theme, generated from tokens.json,
// keeps its words readable (4.5:1 for body, titles and second ink on every
// ground) and keeps dark soft: body near 9.5:1 rather than 15, titles a
// step dimmer than the body; in light, titles a step darker.
func TestWarmIsReadableAndSoft(t *testing.T) {
	warm := kit.Themes[0]
	for _, p := range []kit.Palette{warm.Light, warm.Dark} {
		for name, fg := range map[string]ui.Color{"ink": p.Ink, "inkStrong": p.InkStrong, "ink2": p.Ink2} {
			for bgName, bg := range map[string]ui.Color{"ground": p.Ground, "card": p.Card, "card2": p.Card2} {
				if r := contrast(fg, bg); r < 4.5 {
					t.Errorf("warm dark=%v: %s on %s is %.2f", p.Dark, name, bgName, r)
				}
			}
		}
		// The third ink (times, numbers, notes) and the column against the
		// second-level surface it holds (「看不出块级了」).
		for bgName, bg := range map[string]ui.Color{"ground": p.Ground, "nav": p.Nav, "card2": p.Card2} {
			if r := contrast(p.Ink3, bg); r < 3.4 {
				t.Errorf("warm dark=%v: ink3 on %s is %.2f", p.Dark, bgName, r)
			}
		}
		if !p.Dark && contrast(p.Card2, p.Nav) < 1.04 {
			t.Errorf("warm light: card2 on nav is %.3f, the column's tiles and hovers vanish", contrast(p.Card2, p.Nav))
		}
		if r := contrast(p.OnAccent, p.Accent); r < 4.5 {
			t.Errorf("warm dark=%v: text on the accent is %.2f", p.Dark, r)
		}
		body, title := contrast(p.Ink, p.Ground), contrast(p.InkStrong, p.Ground)
		if p.Dark && (body > 10.5 || title >= body) {
			t.Errorf("warm dark: body %.2f, titles %.2f; want body under 10.5 and titles dimmer ", body, title)
		}
		if !p.Dark && title <= body {
			t.Errorf("warm light: titles %.2f should be darker than body %.2f", title, body)
		}
	}
}

func contrast(a, b ui.Color) float64 {
	lum := func(c ui.Color) float64 {
		ch := func(v uint8) float64 {
			x := float64(v) / 255
			if x <= 0.04045 {
				return x / 12.92
			}
			return math.Pow((x+0.055)/1.055, 2.4)
		}
		return 0.2126*ch(c.R) + 0.7152*ch(c.G) + 0.0722*ch(c.B)
	}
	x, y := lum(a), lum(b)
	if x < y {
		x, y = y, x
	}
	return (x + 0.05) / (y + 0.05)
}

// TestAppearanceIsPickedAndKept: Settings' Mode forces Light or Dark at
// once and the next start uses it; System follows macOS again and forgets
// the choice.
func TestAppearanceIsPickedAndKept(t *testing.T) {
	h := newTestApp(t, &testAPI{}, true)
	var applied []mygo.ThemeSource
	h.a.setSource = func(s mygo.ThemeSource) { applied = append(applied, s) }
	h.waitReady(t)
	tt := h.settings(t)
	h.a.settingsTab = tabAppearance
	h.a.selectSettings()
	tt.Frame()
	for _, m := range appearance.Choices() {
		mustLabel(t, tt, m.Name)
	}
	mustClick(t, tt, "暗色")
	tt.Frame()
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		tt.SetDark(true)
		tt.Frame()
		saveShot(t, tt, dir+"/settings-mode.png")
	}
	if h.a.appearance != mygo.ThemeDark || len(applied) == 0 || applied[len(applied)-1] != mygo.ThemeDark {
		t.Fatalf("Dark not applied: %q %v", h.a.appearance, applied)
	}
	data, err := os.ReadFile(h.a.appearanceFile)
	if err != nil || strings.TrimSpace(string(data)) != "dark" {
		t.Fatalf("not kept: %q, %v", data, err)
	}
	applied = nil
	h.a.loadAppearance()
	if h.a.appearance != mygo.ThemeDark || len(applied) != 1 || applied[0] != mygo.ThemeDark {
		t.Fatalf("next start: %q %v", h.a.appearance, applied)
	}
	mustClick(t, tt, "跟随系统")
	tt.Frame()
	if h.a.appearance != mygo.ThemeSystem || applied[len(applied)-1] != mygo.ThemeSystem {
		t.Fatalf("System not applied: %q %v", h.a.appearance, applied)
	}
	if _, err := os.Stat(h.a.appearanceFile); !os.IsNotExist(err) {
		t.Fatalf("System should forget the choice: %v", err)
	}
	applied = nil
	h.a.loadAppearance()
	if h.a.appearance != mygo.ThemeSystem || len(applied) != 0 {
		t.Fatalf("no file should follow macOS without forcing: %q %v", h.a.appearance, applied)
	}
}

// TestLocalSettingsFromACommand: `heya app theme slate --mode dark` and
// `heya app crash-reports off` write the files; the running Heya sees
// the change and takes it without a click, and its own save is no change.
func TestLocalSettingsFromACommand(t *testing.T) {
	h := newTestApp(t, &testAPI{}, true)
	h.waitReady(t)
	dir := t.TempDir()
	h.a.themeFile, h.a.appearanceFile, h.a.crashChoiceFile, h.a.taskPageFile = filepath.Join(dir, "theme"), filepath.Join(dir, "appearance"), filepath.Join(dir, "crash-reports"), filepath.Join(dir, "task-page.json")
	before := h.a.localSettingsStamp()
	for path, text := range map[string]string{h.a.themeFile: "slate\n", h.a.appearanceFile: "dark\n", h.a.crashChoiceFile: "off\n", h.a.taskPageFile: `{"headerFolded":true,"showTerminal":true}` + "\n"} {
		if err := os.WriteFile(path, []byte(text), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	if h.a.localSettingsStamp() == before {
		t.Fatal("the files' change is not seen")
	}
	var shown []string
	h.a.languageFile, h.a.setLocale = filepath.Join(dir, "language"), func(tag string) { shown = append(shown, tag) }
	if err := os.WriteFile(h.a.languageFile, []byte("en\n"), 0o600); err != nil { // heya app language en
		t.Fatal(err)
	}
	h.a.reloadLocalSettings()
	if h.a.language != "en" || len(shown) != 1 || shown[0] != "en" {
		t.Fatalf("language not taken: %q %v", h.a.language, shown)
	}
	if h.a.reloadLocalSettings(); len(shown) != 1 {
		t.Fatalf("an unchanged language is shown again: %v", shown)
	}
	if kit.Themes[kit.ActiveTheme()].Key != "slate" || h.a.appearance != mygo.ThemeDark || h.a.crashChoice != report.Off || !h.a.taskPage.ShowTerminal || !h.a.taskPage.HeaderFolded {
		t.Fatalf("not taken: %q %q %v", kit.Themes[kit.ActiveTheme()].Key, h.a.appearance, h.a.crashChoice)
	}
	if err := os.Remove(h.a.appearanceFile); err != nil {
		t.Fatal(err)
	}
	h.a.reloadLocalSettings()
	if h.a.appearance != mygo.ThemeSystem {
		t.Fatalf("back to the system's: %q", h.a.appearance)
	}
	kit.SetActiveTheme(0)
}
