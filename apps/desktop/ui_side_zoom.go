package main

import (
	"math"
	"os"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"
)

// The feature's own window zooms: ⌘+ and
// ⌘- step through sideZooms, ⌘0 goes back to 100%, as a browser zooms a
// page, and so do the − 100% + by its 放回右侧. Only that window zooms; the
// right column shares the main window and stays as it is. The zoom is kept
// in a file next to side-pane for the next time.
//
// The window also fits its size (「我希望不要这么细；然后界面也要适配一下
// 大小什么的，因为大小可以拖拽了」): a few coarse steps, and a window dragged
// bigger than the page's own size zooms it up by as much, so its text grows
// with the window instead of staying small in a stretched page.

// sideZooms are the steps the window's zoom takes.
var sideZooms = []float32{1, 1.25, 1.5, 2}

const (
	// sideFitWidth and sideFitHeight are the window size the page is made
	// for (the column's width, a typical page's height): a window
	// bigger in both zooms the page up by the smaller ratio.
	sideFitWidth  = 460
	sideFitHeight = 600
	// sideFitMax is the most fitting adds on top of the chosen step.
	sideFitMax = 1.75
	// sideWindowMaxWidth is the widest the page gets in the window, in its
	// zoomed size: a window wider still centres it.
	sideWindowMaxWidth = 1100
	// sidePageMinWidth and sidePageMinHeight are the least room, in the
	// page's zoomed size, zooming leaves it; also the window's least size.
	sidePageMinWidth  = 380
	sidePageMinHeight = 480
)

// sideZoomFor is the zoom the window shows: the chosen step times what its
// size adds, but never so much that the page gets less room than the column
// it was made for: a small window zoomed
// to 200% would leave it two words a line. Never below 100%.
func sideZoomFor(chosen, width, height float32) float32 {
	z := chosen * sideFit(width, height)
	if width > 0 && height > 0 {
		z = min(z, width/sidePageMinWidth, height/sidePageMinHeight)
	}
	return max(z, 1)
}

// sideFit is how much the window's size zooms the page: 1 up to the size it
// is made for, then the smaller of the two ratios.
func sideFit(width, height float32) float32 {
	if width <= 0 || height <= 0 {
		return 1
	}
	return min(max(min(width/sideFitWidth, height/sideFitHeight), 1), sideFitMax)
}

// sideZoomFile is side-window-zoom beside the side-pane file.
func (a *App) sideZoomFile() string {
	if a.sidePaneFile == "" {
		return ""
	}
	return filepath.Join(filepath.Dir(a.sidePaneFile), "side-window-zoom")
}

// sideZoom is the window's zoom, read from its file the first time; one
// missing or not one of the steps is 100%.
func (a *App) sideZoom() float32 {
	if a.apps.sideZoom != 0 {
		return a.apps.sideZoom
	}
	a.apps.sideZoom = 1
	if file := a.sideZoomFile(); file != "" {
		if data, err := os.ReadFile(file); err == nil {
			if z, err := strconv.ParseFloat(strings.TrimSpace(string(data)), 32); err == nil {
				if i := sideZoomStep(float32(z)); sideZooms[i] == float32(z) {
					a.apps.sideZoom = sideZooms[i]
				}
			}
		}
	}
	return a.apps.sideZoom
}

// sideZoomStep is the index of the step nearest z.
func sideZoomStep(z float32) int {
	best := 0
	for i, s := range sideZooms {
		if math.Abs(float64(s-z)) < math.Abs(float64(sideZooms[best]-z)) {
			best = i
		}
	}
	return best
}

// setSideZoom zooms the window to z and keeps it; a failed save only means
// the next start shows 100%.
func (a *App) setSideZoom(z float32) {
	if z == a.sideZoom() {
		return
	}
	a.apps.sideZoom = z
	file := a.sideZoomFile()
	if file == "" || os.MkdirAll(filepath.Dir(file), 0o700) != nil {
		return
	}
	tmp := file + ".tmp"
	if os.WriteFile(tmp, []byte(strconv.FormatFloat(float64(z), 'f', -1, 32)+"\n"), 0o600) != nil {
		return
	}
	if os.Rename(tmp, file) != nil {
		_ = os.Remove(tmp)
	}
}

// stepSideZoom moves the zoom by delta steps, stopping at either end, and
// not up past what the window has room for.
func (a *App) stepSideZoom(delta int) {
	if delta > 0 && !a.sideZoomCanGrow() {
		return
	}
	if delta < 0 {
		// Down to the first step that shows smaller: a step chosen in a
		// bigger window may show no larger than the ones under it here.
		w, h := a.apps.sideWinW, a.apps.sideWinH
		now := sideZoomFor(a.sideZoom(), w, h)
		for i := sideZoomStep(a.sideZoom()) - 1; i >= 0; i-- {
			if sideZoomFor(sideZooms[i], w, h) < now-0.001 || i == 0 {
				a.setSideZoom(sideZooms[i])
				return
			}
		}
		return
	}
	i := min(sideZoomStep(a.sideZoom())+delta, len(sideZooms)-1)
	a.setSideZoom(sideZooms[i])
}

// sideZoomShown is the zoom the − 100% + says: the chosen step, or less when
// the window has no room for it, leaving out what the window's size adds.
func (a *App) sideZoomShown() float32 {
	w, h := a.apps.sideWinW, a.apps.sideWinH
	return min(a.sideZoom(), sideZoomFor(a.sideZoom(), w, h)/sideFit(w, h))
}

// sideZoomCanGrow says the next step up would show larger in the window as
// it was last drawn (or there is no step up, false).
func (a *App) sideZoomCanGrow() bool {
	i := sideZoomStep(a.sideZoom())
	if i == len(sideZooms)-1 {
		return false
	}
	w, h := a.apps.sideWinW, a.apps.sideWinH
	return sideZoomFor(sideZooms[i+1], w, h) > sideZoomFor(sideZooms[i], w, h)+0.001
}

// sideZoomKeys applies the zoom to the window and takes ⌘+, ⌘- and ⌘0;
// keys without ⌘ are left to the page's typing.
func (a *App) sideZoomKeys(c *ui.Context) {
	if c.Shortcut(ui.Cmd, ui.KeyEqual) || c.Shortcut(ui.Cmd|ui.Shift, ui.KeyEqual) {
		a.stepSideZoom(1)
	}
	if c.Shortcut(ui.Cmd, ui.KeyMinus) {
		a.stepSideZoom(-1)
	}
	if c.Shortcut(ui.Cmd, ui.Key0) {
		a.setSideZoom(1)
	}
	// c.Size is in the zoomed content's size; times the zoom is the window's.
	w, h := c.Size()
	z := c.Zoom()
	a.apps.sideWinW, a.apps.sideWinH = w*z, h*z
	c.SetZoom(sideZoomFor(a.sideZoom(), w*z, h*z))
}

// sideZoomBar is the − 100% + in the window's top strip.
func (a *App) sideZoomBar(c *ui.Context) {
	p := kit.Colors(c.Theme().Dark)
	z := a.sideZoom()
	i := sideZoomStep(z)
	step := func(label string, icon string, delta int, off bool) {
		b := ui.ButtonBase(c).Padding(3, 7).Radius(6).Label(label).Tooltip(label).Disabled(off)
		if b.Hovered() && !off {
			b.Background(p.Card2)
		}
		ink := p.Ink2
		if off {
			ink = p.Ink3
		}
		b.Children(func() { ui.Text(c, icon).FontSize(kit.FontBody).TextColor(ink) })
		if b.Clicked() && !off {
			a.stepSideZoom(delta)
		}
	}
	ui.Row(c).Gap(2).AlignItems(ui.Center).Children(func() {
		step(locales.SideZoomOut(), "−", -1, i == 0) // l10n:content a minus sign
		reset := ui.ButtonBase(c).Padding(3, 6).Radius(6).Label(locales.SideZoomReset()).Tooltip(locales.SideZoomReset())
		if reset.Hovered() {
			reset.Background(p.Card2)
		}
		reset.Children(func() {
			ui.Text(c, strconv.Itoa(int(math.Round(float64(a.sideZoomShown())*100)))+"%").FontSize(kit.FontCaption).TextColor(p.Ink2) // l10n:content a percentage
		})
		if reset.Clicked() {
			a.setSideZoom(1)
		}
		step(locales.SideZoomIn(), "+", 1, !a.sideZoomCanGrow()) // l10n:content a plus sign
	})
}
