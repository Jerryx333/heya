package kit

import (
	"strings"
	"time"

	"heya/apps/desktop/locales"
)

// ClockOf is t's time of day: 24-hour in both languages (the owner's call,
// 2026-11-12). Every time of day the interface shows goes through it or
// StampOf, so the format is set in one place (locale key formatClock).
func ClockOf(t time.Time) string { return t.Format(locales.FormatClock()) }

// StampOf is t in layout, the layout's "15:04" swapped for the language's clock.
func StampOf(t time.Time, layout string) string {
	return t.Format(strings.Replace(layout, "15:04", locales.FormatClock(), 1))
}

func SameDay(a, b time.Time) bool {
	ay, am, ad := a.Date()
	by, bm, bd := b.Date()
	return ay == by && am == bm && ad == bd
}
