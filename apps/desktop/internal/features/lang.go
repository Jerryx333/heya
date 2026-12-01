package features

import (
	"github.com/egoist/mygo/i18n"
	"strings"
)

// Lang is the feature modules' language, including the source-language fallback.
func Lang() string {
	if strings.HasPrefix(i18n.Locale(), "en") {
		return "en"
	}
	return "zh-Hans"
}
