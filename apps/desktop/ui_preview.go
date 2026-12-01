package main

import (
	"fmt"
	"math"
	"heya/apps/desktop/locales"

	"heya/apps/desktop/internal/ui/kit"

	"github.com/egoist/mygo/ui"
)

// Zooming the picture shown large:
// a long screenshot fit to the window was too small to read. It opens fit
// to the window as before; a click, a pinch, ⌘+ or the bar's + zoom in,
// and it scrolls or drags around while larger than the window.
const (
	imageZoomStep = 1.5
	imageZoomMax  = 8
	imageZoomMin  = 0.05
	// imageBar is the height of the zoom bar above the picture, with the
	// panel's gap under it.
	imageBar = 28 + 12
	// imageDragSlop is how far a press moves before it pans, not clicks.
	imageDragSlop = 4
)

// imageFull is whether the picture shown large is at full size yet.
type imageFull uint8

const (
	imageFullDone imageFull = iota
	imageFullLoading
	imageFullFailed
)

// imageZoom is how the picture shown large is zoomed: scale its pixels to
// DIPs, 0 for fit to the window; where it is scrolled; how far the press
// on it has dragged.
type imageZoom struct {
	scale   float32
	scroll  ui.ScrollState
	dragged float32
}

// previewModal shows a thumbnail's picture large; Esc, Close or a click
// beside it closes it.
func (a *App) previewModal(c *ui.Context) {
	if !a.imageOpen {
		a.imageShown, a.imageLoad, a.imageZoom, a.imageSet = nil, nil, imageZoom{}, nil
		return
	}
	w, h := c.Size()
	// What the panel leaves the picture: 94% of the window less its
	// padding and border (themedDialog), and the bar.
	vw := max(160, float32(math.Floor(float64(w*0.94-18))))
	vh := max(120, float32(math.Floor(float64(h*0.94-18-imageBar))))
	// shown is nil while a picture stepped to, never shown in its tile
	// yet, loads: the panel stays, saying so.
	shown := a.imageShown
	iw, ih := int(vw), int(vh)
	if shown != nil {
		iw, ih = shown.Size()
	}
	fit := min(1, vw/float32(max(iw, 1)), vh/float32(max(ih, 1)))
	z := &a.imageZoom
	scale := z.scale
	if scale == 0 {
		scale = fit
	}
	zoomTo := func(s, ax, ay float32) {
		if shown == nil {
			return
		}
		// 0 is fit; otherwise it may go below fit.
		if s != 0 {
			s = min(max(s, min(fit, imageZoomMin)), imageZoomMax)
		} else {
			s = fit
		}
		// Keep the point under ax, ay where it is: the picture is centered
		// while smaller than the view.
		ox, oy := max(0, (vw-float32(iw)*scale)/2), max(0, (vh-float32(ih)*scale)/2)
		px, py := (z.scroll.X+ax-ox)/scale, (z.scroll.Y+ay-oy)/scale
		nx, ny := max(0, (vw-float32(iw)*s)/2), max(0, (vh-float32(ih)*s)/2)
		z.scroll.X, z.scroll.Y = max(0, px*s-ax+nx), max(0, py*s-ay+ny)
		if math.Abs(float64(s/fit-1)) < 0.001 {
			s, z.scroll.X, z.scroll.Y = 0, 0, 0
		}
		z.scale, scale = s, s
		if s == 0 {
			scale = fit
		}
	}
	kit.ThemedDialog(c, &a.imageOpen, func(panel ui.Element) {
		panel.Padding(8)
		// Inside the dialog, which keeps the window's keys while open.
		if c.Shortcut(ui.Cmd, ui.KeyEqual) || c.Shortcut(ui.Cmd|ui.Shift, ui.KeyEqual) {
			zoomTo(scale*imageZoomStep, vw/2, vh/2)
		}
		if c.Shortcut(ui.Cmd, ui.KeyMinus) {
			zoomTo(scale/imageZoomStep, vw/2, vh/2)
		}
		if c.Shortcut(ui.Cmd, ui.Key0) {
			zoomTo(0, 0, 0)
		}
		many := len(a.imageSet) > 1
		if many && c.Shortcut(0, ui.KeyLeft) {
			a.stepImage(-1)
		}
		if many && c.Shortcut(0, ui.KeyRight) {
			a.stepImage(1)
		}
		ui.Row(c).Gap(4).Height(28).AlignItems(ui.Center).Children(func() {
			// Close sits on the left, like other image viewers.
			if kit.CompactOutlineButton(c, locales.PreviewClose()).Label(locales.PreviewCloseImage()).Tooltip(locales.PreviewCloseHint()).Clicked() {
				a.imageOpen = false
			}
			ui.Column(c).Width(12)
			if many {
				if kit.QuietButton(c, "‹").Label(locales.PreviewPrevious()).Tooltip(locales.PreviewPreviousHint()).Disabled(a.imageAt == 0).Clicked() {
					a.stepImage(-1)
				}
				ui.Text(c, fmt.Sprintf("%d / %d", a.imageAt+1, len(a.imageSet))).FontSize(kit.FontBody).TextColor(kit.Colors(c.Theme().Dark).Ink2).MinWidth(44).Center()
				if kit.QuietButton(c, "›").Label(locales.PreviewNext()).Tooltip(locales.PreviewNextHint()).Disabled(a.imageAt == len(a.imageSet)-1).Clicked() {
					a.stepImage(1)
				}
				ui.Column(c).Width(12)
			}
			// No −/+ buttons: pinch, ⌘-scroll and ⌘+/⌘− zoom.
			ui.Text(c, fmt.Sprintf("%d%%", int(scale*100+0.5))).FontSize(kit.FontBody).TextColor(kit.Colors(c.Theme().Dark).Ink2).MinWidth(44).Center()
			if kit.CompactOutlineButton(c, locales.PreviewFit()).Label(locales.PreviewFitLabel()).Tooltip(locales.PreviewFitHint()).Disabled(z.scale == 0).Clicked() {
				zoomTo(0, 0, 0)
			}
			ui.Spacer(c)
			switch a.imageFull {
			case imageFullLoading:
				a.spinner(c)
				ui.Text(c, locales.PreviewLoading()).FontSize(kit.FontBody).TextColor(kit.Colors(c.Theme().Dark).Ink3)
			case imageFullFailed:
				failed := locales.PreviewPreviewOnly()
				if shown == nil {
					failed = locales.PreviewFailed()
				}
				ui.Text(c, failed).FontSize(kit.FontBody).TextColor(kit.Colors(c.Theme().Dark).Danger)
				if kit.RetryButton(c).Label(locales.PreviewRetry()).Clicked() {
					a.loadFullImage()
				}
			}
		})
		view := ui.ScrollBoth(c).Size(vw, vh).TrackScroll(&z.scroll)
		view.HandleInput(func(ev ui.InputEvent) bool {
			switch {
			case ev.Kind == ui.InputZoom && ev.Scale > 0:
				zoomTo(scale*ev.Scale, ev.X, ev.Y)
				return true
			case ev.Kind == ui.InputScroll && ev.Mods&ui.Cmd != 0:
				zoomTo(scale*float32(math.Exp(float64(-ev.DY)/200)), ev.X, ev.Y)
				return true
			}
			return false
		})
		px, py, _ := view.PointerPosition()
		view.Children(func() {
			ui.Column(c).MinWidth(vw).MinHeight(vh).Center().Children(func() {
				img := ui.ButtonBase(c).Label(locales.PreviewZoom()).Size(float32(iw)*scale, float32(ih)*scale)
				img.Children(func() {
					if shown != nil {
						ui.Image(c, shown).Fill()
					} else if a.imageFull == imageFullLoading {
						ui.Column(c).Size(vw, vh).Justify(ui.Center).AlignItems(ui.Center).Children(func() { a.spinner(c) })
					}
				})
				a.imageMenu(c, img, a.imageLoad)
				if z.scale != 0 {
					img.Cursor(ui.CursorGrab)
					if img.Pressed() {
						img.Cursor(ui.CursorGrabbing)
					}
				}
				// A press pans the picture larger than the view; one that
				// stays put toggles fit and readable size at the point.
				if dx, dy, ok := img.Dragged(); ok {
					z.dragged += float32(math.Abs(float64(dx)) + math.Abs(float64(dy)))
					if z.dragged > imageDragSlop {
						z.scroll.X, z.scroll.Y = max(0, z.scroll.X-dx), max(0, z.scroll.Y-dy)
					}
				}
				if img.Clicked() && z.dragged <= imageDragSlop && shown != nil {
					if z.scale == 0 {
						zoomTo(max(1, fit*2), px, py)
					} else {
						zoomTo(0, 0, 0)
					}
				}
				if !img.Pressed() {
					z.dragged = 0
				}
			})
		})
	})
	if !a.imageOpen {
		a.imageShown, a.imageLoad, a.imageZoom, a.imageSet = nil, nil, imageZoom{}, nil
	}
}
