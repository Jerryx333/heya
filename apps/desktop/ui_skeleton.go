package main

import (
	"time"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"
)

// skeleton draws grey blocks shaped like what is being read, in place of a
// 「读取中…」 line. They breathe slowly while the window is in front and
// stand still behind it, as the spinner does (a.front). Assistive technology
// reads label.
func (a *App) skeleton(c *ui.Context, shape kit.SkeletonShape, label string) ui.Element {
	p := kit.Colors(c.Theme().Dark)
	bar := func(width, height float32) {
		ui.Row(c).FillWidth().Children(func() {
			ui.Column(c).Grow(width).Height(height).Radius(height / 2).Background(p.Card2)
			if width < 1 {
				ui.Column(c).Grow(1 - width)
			}
		})
	}
	report := func(lines ...float32) {
		ui.Column(c).FillWidth().Gap(9).Children(func() {
			bar(0.22, 9)
			for _, w := range lines {
				bar(w, 11)
			}
		})
	}
	box := ui.Column(c).FillWidth().Gap(18).Padding(4, 0)
	box.Children(func() {
		switch shape {
		case kit.SkeletonTimeline:
			report(1, 0.94, 0.7)
			ui.Row(c).FillWidth().Children(func() {
				ui.Column(c).Grow(0.45)
				ui.Column(c).Grow(0.55).Height(38).Radius(kit.RadiusBox).Background(p.Card2)
			})
			report(1, 0.9, 0.96, 0.5)
		case kit.SkeletonList:
			for _, w := range []float32{0.7, 0.55, 0.8, 0.6} {
				ui.Column(c).FillWidth().Gap(7).Children(func() {
					bar(w, 11)
					bar(w*0.6, 8)
				})
			}
		case kit.SkeletonDoc:
			bar(0.4, 16)
			report(1, 0.96, 0.88, 0.6)
			report(1, 0.92, 0.75)
		}
	})
	if a.front {
		box.Opacity(0.55 + 0.45*box.Loop("pulse", 1600*time.Millisecond, ui.Bounce(ui.EaseInOut)))
	}
	if label == "" {
		label = locales.CommonLoading()
	}
	return box.Label(label)
}
