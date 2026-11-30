package main

import (
	"os"
	"strings"
	"testing"
)

// TestNavColumnIsDraggedWider: dragging the left column's right edge sets
// its width, held within its bounds, kept for the next start; a double
// click goes back to the default.
func TestNavColumnIsDraggedWider(t *testing.T) {
	h := newTestApp(t, &testAPI{}, true)
	h.waitReady(t)
	tt := h.main(t)
	tt.Frame()
	drag := func(from, to float32) {
		tt.Move(from, 300)
		tt.Press(from, 300)
		for i := 1; i <= 4; i++ {
			tt.Move(from+(to-from)*float32(i)/4, 300)
			tt.Frame()
		}
		tt.Release(to, 300)
		tt.Frame()
	}
	drag(navWidthDefault+1, 421)
	if h.a.navW != 420 {
		t.Fatalf("width %v, want 420", h.a.navW)
	}
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		saveShot(t, tt, dir+"/nav-wide.png")
	}
	data, err := os.ReadFile(h.a.navWidthFile)
	if err != nil || strings.TrimSpace(string(data)) != "420" {
		t.Fatalf("not kept: %q, %v", data, err)
	}
	h.a.navW = 0
	h.a.loadNavWidth()
	if h.a.navW != 420 {
		t.Fatalf("next start uses %v", h.a.navW)
	}
	drag(420, 900)
	if h.a.navW != navWidthMax {
		t.Fatalf("width %v past the most", h.a.navW)
	}
	drag(navWidthMax, 50)
	if h.a.navW != navWidthMin {
		t.Fatalf("width %v past the least", h.a.navW)
	}
	tt.ClickAt(navWidthMin, 300)
	tt.ClickAt(navWidthMin, 300)
	tt.Frame()
	tt.Frame()
	if h.a.navW != navWidthDefault {
		t.Fatalf("double click left %v", h.a.navW)
	}
	if err := os.WriteFile(h.a.navWidthFile, []byte("9000\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	h.a.navW = 0
	h.a.loadNavWidth()
	if h.a.navWidth() != navWidthDefault {
		t.Fatal("a width out of range should fall back to the default")
	}
}
