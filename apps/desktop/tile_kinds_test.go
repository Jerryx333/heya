package main

import "testing"

// TestClosedIsNotDone: a closed task has its own mark, not done's check, and
// a read session that is done draws a task's done disc ( 细节普查 第 5 批).
func TestClosedIsNotDone(t *testing.T) {
	if got := taskTileGlyph("closed", false, false); got != "closed" {
		t.Fatalf("closed → %q", got)
	}
	if got := taskTileGlyph("done", false, false); got != "done" {
		t.Fatalf("done → %q", got)
	}
	for _, c := range []struct {
		status, state  string
		report, accent bool
		want           string
	}{
		{"closed", "done", false, false, "closed"},
		{"stopped", "done", false, false, "closed"},
		{"closed", "error", false, true, "error"}, // DisplayState error after closing
		{"closed", "waiting", false, true, "waiting"},
		{"closed", "done", true, false, "done"}, // a report
		{"closed", "done", false, true, "done"}, // unread
		{"idle", "done", false, false, "done"},
	} {
		if got := taskRowTile(c.status, c.state, c.report, c.accent); got != c.want {
			t.Errorf("taskRowTile(%+v) = %q", c, got)
		}
	}
	for state, want := range map[string]bool{"done": true, "idle": true, "working": false, "waiting": false, "error": false, "unknown": false} {
		if sessionDone(state) != want {
			t.Errorf("sessionDone(%q) = %v", state, !want)
		}
	}
}
