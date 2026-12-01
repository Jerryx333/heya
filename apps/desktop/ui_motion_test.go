package main

import (
	"math"
	"os"
	"path/filepath"
	"testing"
	"time"

	"heya/apps/desktop/internal/ui/kit"

	"github.com/egoist/mygo/ui"
)

// Observe the actual posed accessibility bounds, not the requested target.
func TestButtonPressFeedback(t *testing.T) {
	buttons := []struct {
		name string
		make func(*ui.Context, string) ui.Element
	}{
		{"outline", kit.OutlineButton}, {"quiet", kit.QuietButton},
		{"retry", func(c *ui.Context, label string) ui.Element { return kit.RetryButton(c).Label(label) }},
		{"accent", kit.AccentTextButton}, {"primary", kit.PrimaryButton},
		{"icon", func(c *ui.Context, label string) ui.Element { return kit.IconButton(c, kit.IconCross, label) }},
		{"danger", kit.DangerButton},
	}
	for _, button := range buttons {
		t.Run(button.name, func(t *testing.T) {
			tt := ui.NewTester(func(c *ui.Context) {
				kit.UsePalette(c)
				ui.Column(c).Padding(30).Children(func() { button.make(c, "motion-test").Width(160).Height(40) })
			}, 220, 100)
			bounds := func() ui.Rect {
				info, ok := tt.Access("motion-test")
				if !ok {
					t.Fatal("button missing from accessibility tree")
				}
				return info.Bounds
			}
			original := bounds()
			x, y := original.X+original.W/2, original.Y+original.H/2
			tt.Press(x, y)
			tt.Advance(120 * time.Millisecond)
			if scale := bounds().W / original.W; math.Abs(float64(scale-0.97)) > 0.002 {
				t.Fatalf("held scale = %v, want 0.97", scale)
			}
			shot := func(name string) {
				if dir := os.Getenv("HEYA_SHOT"); dir != "" && button.name == "primary" {
					saveShot(t, tt, filepath.Join(dir, name))
				}
			}
			shot("button-pressed.png")
			tt.Release(x, y)
			tt.Advance(1500 * time.Millisecond)
			if scale := bounds().W / original.W; math.Abs(float64(scale-1)) > 0.001 {
				t.Fatalf("released scale = %v, want 1", scale)
			}
			shot("button-released.png")
			tt.SetPreferences(ui.Preferences{ReduceMotion: true})
			tt.Press(x, y)
			for range 10 {
				tt.Advance(time.Second / 60)
				if bounds().W != original.W {
					t.Fatal("Reduce Motion scaled a held button")
				}
			}
			tt.Release(x, y)
			tt.Advance(time.Second)
			if bounds().W != original.W {
				t.Fatal("Reduce Motion scaled a released button")
			}
		})
	}
}

func TestPlanCompletionFeedback(t *testing.T) {
	done, visible := true, true
	var stroke float32
	tt := ui.NewTester(func(c *ui.Context) {
		if visible {
			ui.Column(c).Padding(20).Children(func() { stroke = planBox(c, done, false, kit.Colors(false)) })
		}
	}, 80, 80)
	if stroke != 1 {
		t.Fatal("initially completed step animated")
	}
	done = false
	tt.Frame()
	done = true
	tt.Frame()
	if stroke != 0 {
		t.Fatalf("new completion did not start drawing: %v", stroke)
	}
	tt.Advance(150 * time.Millisecond)
	if stroke <= 0 || stroke >= 1 {
		t.Fatalf("no intermediate stroke: %v", stroke)
	}
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		saveShot(t, tt, filepath.Join(dir, "plan-completing.png"))
	}
	tt.Advance(time.Second)
	if stroke != 1 {
		t.Fatal("completion never finished")
	}
	done = false
	tt.Frame()
	visible = false
	tt.Frame()
	done = true // Completed while the page was closed: reopening must establish a baseline.
	visible = true
	tt.Frame()
	if stroke != 1 {
		t.Fatal("reopening a completed step animated")
	}
	done = false
	tt.Frame()
	tt.SetPreferences(ui.Preferences{ReduceMotion: true})
	done = true
	tt.Frame()
	if stroke != 1 {
		t.Fatal("Reduce Motion animated completion")
	}
}
