package main

import (
	"bytes"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

// TestSpinnersStillBehind: a spinner turns while Heya is in front; behind
// another app it stands still, so the window can go idle.
func TestSpinnersStillBehind(t *testing.T) {
	for _, front := range []bool{true, false} {
		a := &App{front: front}
		tt := ui.NewTester(func(c *ui.Context) { a.statusTile(c, "working", false) }, 64, 64)
		tt.Frame()
		before := bytes.Clone(tt.Image().Pix)
		tt.Advance(450 * time.Millisecond)
		if moved := !bytes.Equal(before, tt.Image().Pix); moved != front {
			t.Errorf("in front %v: moved %v", front, moved)
		}
	}
}

// TestElapsedNext: the round's time redraws when its words change, each
// second in the first minute, then each minute.
func TestElapsedNext(t *testing.T) {
	for _, tc := range []struct {
		ms   int64
		next time.Duration
	}{
		{-5, time.Second},
		{0, time.Second},
		{59_500, 500 * time.Millisecond},
		{60_000, time.Minute},
		{61_000, 59 * time.Second},
		{3_599_000, time.Second},
		{3_660_000, time.Minute},
	} {
		if got := elapsedNext(tc.ms); got != tc.next {
			t.Errorf("elapsedNext(%d) = %v, want %v", tc.ms, got, tc.next)
		}
		if tc.ms >= 0 && elapsedText(tc.ms) == elapsedText(tc.ms+tc.next.Milliseconds()) {
			t.Errorf("%d ms: %q still at the next redraw", tc.ms, elapsedText(tc.ms))
		}
	}
}
