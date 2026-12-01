package english

import (
	"reflect"
	"strings"
	"testing"

	"github.com/egoist/mygo/i18n"
	"github.com/egoist/mygo/ui"
)

func TestTextsComplete(t *testing.T) {
	for _, text := range []texts{zh, en} {
		v := reflect.ValueOf(text)
		for i := 0; i < v.NumField(); i++ {
			if v.Field(i).IsZero() {
				t.Errorf("missing %s", v.Type().Field(i).Name)
			}
		}
	}
}

func englishLocale(t *testing.T) {
	t.Helper()
	i18n.SetLocaleFunc(func() string { return "en" })
	t.Cleanup(func() { i18n.SetLocaleFunc(func() string { return "" }) })
}

func TestEntryAndSettingsEnglish(t *testing.T) {
	m := quiet(serve(`{}`), nil)
	m.LoadEntry()
	p := &page{m: m}
	tt := ui.NewTester(func(c *ui.Context) {
		ui.Column(c).Fill().Children(func() {
			if p.settings {
				p.settingsPanel(c, buildColors())
			} else {
				p.entry(c, buildColors())
			}
		})
	}, 440, 1600)
	tt.Frame()
	if !tt.HasText("自由练") {
		t.Fatal(tt.Texts())
	}
	englishLocale(t)
	tt.SetLocale("en")
	tt.Frame()
	for _, want := range []string{"Free practice", "Continue", "Beginner"} {
		if !tt.HasText(want) {
			t.Fatal(want, tt.Texts())
		}
	}
	if tt.HasText("自由练") {
		t.Fatal(tt.Texts())
	}
	p.settings = true
	tt.Frame()
	for _, want := range []string{"Practice settings", "Speech rate", "Key sound"} {
		if !tt.HasText(want) {
			t.Fatal(want, tt.Texts())
		}
	}
	if tt.HasText("练习设置") || tt.HasText("关") {
		t.Fatal(tt.Texts())
	}
}

func TestBuildPanelEnglishAndLanguageChange(t *testing.T) {
	m := quiet(serve(`{}`), nil)
	m.BuildSupported = true
	m.BuildFailure = "invalid"
	p := &page{m: m}
	tt := ui.NewTester(func(c *ui.Context) { ui.Column(c).Fill().Children(func() { p.buildPanel(c, buildColors()) }) }, 440, 900)
	tt.Frame()
	if !tt.HasText("内容不对，换一段再试") {
		t.Fatal(tt.Texts())
	}
	englishLocale(t)
	tt.SetLocale("en")
	tt.Frame()
	for _, want := range []string{"New course", "Paste some English", "Generate", "This content isn’t valid. Try something else."} {
		if !tt.HasText(want) {
			t.Fatal(want, tt.Texts())
		}
	}
	for _, text := range tt.Texts() {
		if strings.Contains(text, "新建课程") || strings.Contains(text, "内容不对") {
			t.Fatal(text)
		}
	}
}

func TestEnglishCountsAndFailures(t *testing.T) {
	englishLocale(t)
	for _, tc := range []struct{ got, want string }{
		{en.CardsDays(1), "1 day"}, {en.CardsDays(2), "2 days"},
		{en.PageAnswer(1), "Your answer, 1 word"}, {en.PageAnswer(2), "Your answer, 2 words"},
		{en.MemoryCardAll(1), "1 block · All typed"}, {en.MemoryCardAll(2), "2 blocks · All typed"},
	} {
		if tc.got != tc.want {
			t.Errorf("%q != %q", tc.got, tc.want)
		}
	}
	if Feature.Detail() != "Learn English by playing" {
		t.Fatal(Feature.Detail())
	}
}

func TestStoredFailuresRelabelWithoutReload(t *testing.T) {
	m := quiet(serve(`{}`), nil)
	m.SaveError = "failed"
	m.CircleSaveError = "invalid"
	m.BuildPollError = "progress"
	if m.saveError() != zh.ModelSaveFailed(zh.ModelErrorUnknown) || m.circleSaveError() != zh.CircleNameInvalid || m.buildPollError() != zh.BuildProgressUnavailable {
		t.Fatal("source-language errors changed")
	}
	englishLocale(t)
	if m.saveError() != en.ModelSaveFailed(en.ModelErrorUnknown) || m.circleSaveError() != en.CircleNameInvalid || m.buildPollError() != en.BuildProgressUnavailable {
		t.Fatal("stored errors did not relabel")
	}
	if KeyPacks()[0].Name != "Off" || WrongSounds()[1].Name != "Buzzer" {
		t.Fatal("sound choices cached their language")
	}
}
