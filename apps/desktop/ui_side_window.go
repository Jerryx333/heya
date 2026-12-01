package main

import (
	"github.com/egoist/mygo"
	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/features"
	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"
)

// The right column opens outside the page (「这个侧栏是不是最好是在外面
// 出来，而不是在这个框这里，不然这里的文字就被遮挡住了」): a window too narrow
// for it grows to the right by what the column needs, moving left only as
// far as the screen's edge asks; shutting the column gives the window its
// old frame back, unless it was moved or resized meanwhile. A screen too
// small for all three still lays the column over the page (sideOverlays).

// sideWidening is the window's frame before and after opening the column.
type sideWidening struct{ before, after mygo.Rectangle }

// sideGrownBounds is the window frame with room for the column: frame and
// content are the window's bounds and its page area, need the page width
// wanted, work the screen's work area (zero when unknown). ok is false when
// the window already has room or the screen gives none more.
func sideGrownBounds(frame, content mygo.Rectangle, need int, work mygo.Rectangle) (mygo.Rectangle, bool) {
	grow := need - content.Width
	if grow <= 0 {
		return frame, false
	}
	out := frame
	out.Width += grow
	if work.Width > 0 {
		out.Width = min(out.Width, work.Width)
		if right := work.X + work.Width; out.X+out.Width > right {
			out.X = right - out.Width
		}
		out.X = max(out.X, work.X)
	}
	if out == frame {
		return frame, false
	}
	return out, true
}

// workAreaOf is the work area of the display the frame lies most on.
func workAreaOf(frame mygo.Rectangle) mygo.Rectangle {
	var best mygo.Rectangle
	bestArea := -1
	for _, d := range mygo.Screen.Displays() {
		w := d.WorkArea
		dx := min(frame.X+frame.Width, w.X+w.Width) - max(frame.X, w.X)
		dy := min(frame.Y+frame.Height, w.Y+w.Height) - max(frame.Y, w.Y)
		area := max(dx, 0) * max(dy, 0)
		if area > bestArea {
			best, bestArea = w, area
		}
	}
	return best
}

// widenForSide grows the main window for the column just shown (opened,
// or still open from the last run).
func (a *App) widenForSide() {
	a.apps.widenLater = false
	win := a.mainWindow()
	if win == nil {
		return
	}
	if _, open := a.sideShown(); !open {
		return
	}
	if win.IsFullScreen() || win.IsMaximized() {
		a.apps.widenLater = true // tried again as the window leaves full screen
		return
	}
	frame := win.Bounds()
	need := int(a.navWidth()) + sideWidth + sideMinContent
	grown, ok := sideGrownBounds(frame, win.ContentBounds(), need, workAreaOf(frame))
	if !ok {
		return
	}
	win.SetBounds(grown)
	a.apps.widened = &sideWidening{before: frame, after: win.Bounds()}
}

// widenAfterFullScreen is the window leaving full screen: a column shown
// while it was full screen comes out beside the page now.
func (a *App) widenAfterFullScreen() {
	if a.apps.widenLater {
		a.widenForSide()
	}
}

// narrowAfterSide gives the window back the frame it had before the column
// opened, if it still has the one opening gave it.
func (a *App) narrowAfterSide() {
	w := a.apps.widened
	a.apps.widened = nil
	win := a.mainWindow()
	if w == nil || win == nil || win.IsFullScreen() || win.Bounds() != w.after {
		return
	}
	win.SetBounds(w.before)
}

// openSideToggle is the menu's English item (⌘E): opens the main window and
// opens or shuts the right column there. While English is in a window of its
// own, it puts it back in the column, so pressing ⌘E again shuts it
// .
func (a *App) openSideToggle() {
	a.uiUpdate(func() {
		if a.apps.sideWindow && a.apps.side != "" {
			a.putBackSide()
			return
		}
		if a.desktop {
			go a.openMain()
		}
		a.toggleRightPane()
	})
}

// toggleRightPane opens or shuts the first column-page feature heya serves.
func (a *App) toggleRightPane() {
	if name := a.sideShortcutFeature(); name != "" {
		a.toggleSide(name)
	}
}

// sideShortcutFeature is the feature ⌘E opens: the first column page heya serves.
func (a *App) sideShortcutFeature() string {
	for _, f := range shownFeatures(a.apps.names) {
		if f.RightPane && f.New != nil {
			return f.Name
		}
	}
	return ""
}

// The English page can also be a window of its own (「右上角点一下
// 能够独立出来一个窗口，类似设置页也是独立的窗口…也可以支持它再回到右侧，
// 两种方式都支持」): the column's pop-out button moves it there, its 放回右侧
// button moves it back, and closing its window turns English off. One page
// object is drawn in one place only; Shown/Hidden follow it between windows.

// showSideWindow makes the window if it is not open and brings it to the
// front, from a goroutine (the pop-out click asks while a frame is drawn).
// Tests have no desktop, so none is made; they draw sideWindowView themselves.
func (a *App) showSideWindow() {
	if !a.apps.sideWindow || a.apps.side == "" {
		return
	}
	if !a.desktop && !a.web {
		return
	}
	name := a.apps.side
	title := name
	if f, ok := featureNamed(name); ok {
		title = f.Title()
	}
	go func() {
		a.sideMake.Lock()
		defer a.sideMake.Unlock()
		a.mu.Lock()
		win := a.sideWin
		a.mu.Unlock()
		if win == nil {
			win = mygo.NewWindow(mygo.WindowOptions{
				Title:         title,
				Width:         440,
				Height:        820,
				MinWidth:      sidePageMinWidth,
				MinHeight:     sidePageMinHeight,
				TitleBarStyle: mygo.TitleBarHidden,
				StateKey:      "side-" + name,
				Content:       ui.View(a.sideWindowView),
			})
			a.mu.Lock()
			a.sideWin = win
			a.mu.Unlock()
			win.OnClosed(func() {
				a.mu.Lock()
				if a.sideWin == win {
					a.sideWin = nil
				}
				a.mu.Unlock()
				a.uiUpdate(a.sideWindowClosed)
				a.invalidateWindows()
			})
		}
		win.Show()
		win.Focus()
	}()
}

// popOutSide moves the column's page into a window of its own: the column
// shuts (giving the main window back its width as the Close button does) and
// the window shows the same page.
func (a *App) popOutSide(name string) {
	if name == "" || a.apps.side != name || a.apps.sideWindow {
		return
	}
	a.hideSide()
	a.narrowAfterSide()
	a.apps.sideWindow = true
	a.apps.sideReturning = false
	a.apps.sideWinShown = false
	a.saveSidePane()
	a.showSideWindow()
	a.invalidateWindows()
}

// putBackSide closes the window and shows the page in the right column
// again, widening the main window as opening the column does.
func (a *App) putBackSide() {
	a.mu.Lock()
	win := a.sideWin
	a.mu.Unlock()
	if win == nil {
		a.apps.sideReturning = true
		a.sideWindowClosed()
		a.invalidateWindows()
		return
	}
	if a.desktop {
		go a.openMain()
	}
	a.apps.sideReturning = true
	win.Close()
}

// sideWindowClosed follows the window closing: 放回右侧 keeps English and
// shows it in the column; the red button or ⌘W turns English off.
func (a *App) sideWindowClosed() {
	name := a.apps.side
	returning := a.apps.sideReturning
	a.apps.sideReturning = false
	if a.apps.sideWinShown {
		if page := a.apps.pages[name]; page != nil {
			page.Hidden()
		}
		a.apps.sideWinShown = false
	}
	a.apps.sideWindow = false
	if !returning {
		a.apps.side = ""
	}
	a.saveSidePane()
}

// sideWindowView is the feature's own window: the title bar with 放回右侧,
// then the page itself, with its overlay (one page drawn in one place).
func (a *App) sideWindowView(c *ui.Context) {
	if a.trialExpired() {
		if a.apps.sideWinShown {
			if page := a.apps.pages[a.apps.side]; page != nil {
				page.Hidden()
			}
			a.apps.sideWinShown = false
		}
		kit.UsePalette(c)
		firstPage(c, func() { firstTitle(c, locales.CloudTrialEnded()) })
		return
	}
	kit.UsePalette(c)
	kit.SetMenuFloor(0) // no left column here
	a.sideZoomKeys(c)
	p := kit.Colors(c.Theme().Dark)
	ui.Column(c).Fill().Background(p.Ground).Children(func() {
		name := a.apps.side
		if !a.apps.sideWindow || name == "" {
			return
		}
		f, ok := featureNamed(name)
		if !ok {
			return
		}
		a.sideWindowTitleBar(c, f.Title())
		// 放回右侧 was clicked in that strip: the page left this window.
		if !a.apps.sideWindow {
			return
		}
		if !a.featureServed(name) {
			return
		}
		page := a.appPage(name)
		if page == nil {
			return
		}
		if !a.apps.sideWinShown {
			a.apps.sideWinShown = true
			page.Shown()
		}
		dx, dy := a.featureOffsetOf(c, name)
		// A wide window centres the page rather than stretching it.
		ui.Row(c).Grow(1).FillWidth().Justify(ui.Center).AlignItems(ui.Stretch).Children(func() {
			ui.Column(c).Grow(1).FillHeight().MaxWidth(sideWindowMaxWidth).Translate(dx, dy).Children(func() {
				page.View(c, featureColors(c))
			})
		})
		if o, ok := page.(features.Overlay); ok {
			o.Overlay(c.Key("overlay-"+name), featureColors(c))
		}
	})
}

// sideWindowTitleBar is the strip under the window's buttons: the title on
// the left, 放回右侧 on the right, and the whole strip moves the window.
func (a *App) sideWindowTitleBar(c *ui.Context, title string) {
	p := kit.Colors(c.Theme().Dark)
	bar := c.TitleBar()
	ui.Row(c).FillWidth().Height(max(bar.Height, 38)).Shrink(0).AlignItems(ui.Center).
		Padding(0, 10, 0, max(bar.Left, 10)).Gap(8).
		BorderWidth(0, 0, 1, 0).BorderColor(p.Line).DragWindow().Children(func() {
		ui.Text(c, title).FontSize(kit.FontBody).Bold().TextColor(p.InkStrong)
		ui.Spacer(c)
		a.sideZoomBar(c)
		back := ui.ButtonBase(c).Padding(4, 8).Radius(6).Tooltip(locales.SideWindowReturn())
		if back.Hovered() {
			back.Background(p.Card2)
		}
		back.Children(func() { ui.Text(c, locales.SideWindowReturn()).FontSize(kit.FontBody).TextColor(p.Ink2) })
		if back.Clicked() {
			a.putBackSide()
		}
	})
}
