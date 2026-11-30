package report

import "testing"

func TestGlobalShortcutFailureLogAllowed(t *testing.T) {
	const line = `time=2026-11-18T10:00:00+07:00 level=WARN msg="global shortcut registration failed"`
	if got := cleanLogLine(line); got != line {
		t.Fatalf("shortcut failure missing from report: %q", got)
	}
}

func TestShortcutSettingsLogsAllowed(t *testing.T) {
	for _, message := range []string{"shortcuts file unavailable or invalid; using defaults", "global shortcut rollback failed", "shortcuts rollback save failed"} {
		line := `time=2026-11-18T10:00:00+07:00 level=WARN msg="` + message + `"`
		if got := cleanLogLine(line); got != line {
			t.Fatalf("shortcut message dropped: %q", got)
		}
	}
}
