package english

import (
	"image/png"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

// HEYA_SHOT=<目录> writes the five pictures the typing cat  was approved
// by, at the column's size (420×700): the cat waiting with both paws on the
// keyboard's top edge, a paw down on Q, on L and on the space bar with the key
// lit green and its keycap up, and the paw back on the top edge after Q.
func TestCatShots(t *testing.T) {
	dir := os.Getenv("HEYA_SHOT")
	if dir == "" {
		t.Skip("HEYA_SHOT unset")
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	m, p, col := widePage()
	m.Settings.HideSplitHelp = true
	m.Start(ModeWord)
	p.focus = true
	tt := ui.NewTester(func(c *ui.Context) { p.View(c, col) }, 420, 700)
	m.now = tt.Now
	now := tt.Now()

	shot := func(name, tap string, armAge, capAge time.Duration) {
		m.CatKeys = nil
		m.catArms = [2]catArm{}
		m.CatPaw = CatLeft
		m.CatAt = now.Add(-time.Second)
		if tap != "" {
			paw := CatLeft
			if b, _ := catKeyBoxFor(tap); b.center().x > catRefW/2 {
				paw = CatRight
			}
			if tap == "space" { // the nearer paw at rest: the board's space bar is left of the middle
				paw = CatLeft
			}
			m.CatPaw = paw
			m.catArms[paw] = catArm{key: tap, from: catPawHome(paw), target: catDropPoint(catKeyBoxOf(tap)), at: now.Add(-armAge)}
			m.CatAt = now.Add(-armAge)
			// The keycap is a little further into its pop than the paw is into
			// its tap, as the sample's frozen press picture shows: the paw on
			// the key, the key lit, its cap up.
			m.CatKeys = catKeycapsAdd(nil, tap, now.Add(-capAge), false)
		}
		tt.Frame()
		tt.Frame()
		file, err := os.Create(filepath.Join(dir, name))
		if err != nil {
			t.Fatal(err)
		}
		encodeErr := png.Encode(file, tt.Image())
		closeErr := file.Close()
		if encodeErr != nil {
			t.Fatal(encodeErr)
		}
		if closeErr != nil {
			t.Fatal(closeErr)
		}
	}

	shot("cat-idle.png", "", 0, 0)
	shot("cat-press-q.png", "q", 100*time.Millisecond, 200*time.Millisecond)
	shot("cat-press-l.png", "l", 100*time.Millisecond, 200*time.Millisecond)
	shot("cat-press-space.png", "space", 100*time.Millisecond, 200*time.Millisecond)
	shot("cat-rest-q.png", "q", 300*time.Millisecond, 300*time.Millisecond)
}
