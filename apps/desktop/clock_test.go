package main

import (
	"heya/apps/desktop/internal/pages/toolkit"
	"testing"
	"time"

	"github.com/egoist/mygo/i18n"
)

// A time of day is 24-hour in both languages, wherever the interface shows
// one (the owner asked for 24-hour in English too).
func TestClockFollowsLanguage(t *testing.T) {
	at := time.Date(2026, 11, 12, 15, 4, 0, 0, time.Local)
	morning := time.Date(2026, 11, 12, 9, 5, 0, 0, time.Local)
	say := func(tag string) {
		i18n.SetLocaleFunc(func() string { return tag })
	}
	t.Cleanup(func() { say("") })
	// Chinese said outright: a test before this one may have left the
	// locale func returning "" (showLanguage's cleanup), which formats in English.
	say("zh-Hans")

	for _, c := range []struct{ got, want string }{
		{clockOf(at), "15:04"},
		{clockOf(morning), "09:05"},
		{clockText(at.UnixMilli()), "15:04"},
		{stampOf(at, "01-02 15:04"), "11-12 15:04"},
		{toolkit.CheckedTime(at.UnixMilli()), "11月12日 15:04"},
	} {
		if c.got != c.want {
			t.Errorf("Chinese: got %q, want %q", c.got, c.want)
		}
	}
	say("en")
	for _, c := range []struct{ got, want string }{
		{clockOf(at), "15:04"},
		{clockOf(morning), "09:05"},
		{clockText(at.UnixMilli()), "15:04"},
		{stampOf(at, "01-02 15:04"), "11-12 15:04"},
		{stampOf(at, "2006-01-02"), "2026-11-12"},
		{toolkit.CheckedTime(at.UnixMilli()), "Nov 12, 15:04"},
	} {
		if c.got != c.want {
			t.Errorf("English: got %q, want %q", c.got, c.want)
		}
	}
}
