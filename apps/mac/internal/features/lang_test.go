package features

import (
	"github.com/egoist/mygo/i18n"
	"testing"
)

func TestLang(t *testing.T) {
	t.Cleanup(func() { i18n.SetLocaleFunc(func() string { return "" }) })
	for _, tc := range []struct{ tag, want string }{{"", "zh-Hans"}, {"zh-Hans", "zh-Hans"}, {"en", "en"}, {"en-GB", "en"}, {"fr", "zh-Hans"}} {
		i18n.SetLocaleFunc(func() string { return tc.tag })
		if got := Lang(); got != tc.want {
			t.Errorf("%s: %s", tc.tag, got)
		}
	}
}
