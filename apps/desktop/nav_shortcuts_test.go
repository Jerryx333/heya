package main

import (
	"os"
	"testing"
)

// The left column prints the keys of the rows that have one: New task ⌘N,
// 要事 ⌘1 and the English column ⌘E.
func TestNavShortcutChips(t *testing.T) {
	h := newTestApp(t, &testAPI{plugins: []string{"english"}}, true)
	h.waitReady(t)
	tt := h.main(t)
	tt.Frame()
	tt.Frame()
	for _, key := range []string{"⌘N", "⌘1", "⌘E"} {
		if !tt.HasText(key) {
			t.Fatalf("%s is not shown in the left column", key)
		}
	}
	if !tt.HasText("要处理 · 今天") { // no 成果 off heya's own Mac
		t.Fatal("要事 has no line under it before the page is read")
	}
	if path := os.Getenv("HEYA_NAV_SHOT"); path != "" {
		saveShot(t, tt, path)
	}
}

// Without the English column heya serves, there is no ⌘E to show.
func TestNavShortcutChipsNoEnglish(t *testing.T) {
	h := newTestApp(t, &testAPI{}, true)
	h.waitReady(t)
	tt := h.main(t)
	tt.Frame()
	tt.Frame()
	if tt.HasText("⌘E") {
		t.Fatal("⌘E is shown without the English column")
	}
}
