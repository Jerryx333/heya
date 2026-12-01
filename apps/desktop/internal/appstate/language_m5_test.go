package appstate

import (
	"github.com/egoist/mygo/i18n"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/locales"
	"testing"
)

func TestM5RetainedFailureUsesCurrentLanguage(t *testing.T) {
	t.Cleanup(func() { i18n.SetLocaleFunc(func() string { return "" }) })
	failure := &heyaapi.Error{Status: 503}
	stored := locales.Message("highlightsReadFailed", keepError("describe", failure))
	i18n.SetLocaleFunc(func() string { return "zh-Hans" })
	if got := localized(stored); got != "没读到要事：Heya 正忙，稍后再试" {
		t.Fatal(got)
	}
	i18n.SetLocaleFunc(func() string { return "en" })
	if got := localized(stored); got != "Couldn’t load highlights: Heya is busy. Try again shortly." {
		t.Fatal(got)
	}
}
