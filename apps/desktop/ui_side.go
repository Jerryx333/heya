package main

import (
	"os"
	"heya/apps/desktop/internal/flavor"
	"heya/apps/desktop/locales"
	"path/filepath"
	"strings"

	"heya/apps/desktop/internal/ui/kit"

	"github.com/egoist/mygo/ui"
)

// The right column (「如果是mac就点击在右侧再开一栏，这样就
// 不影响任务了。我可以边干任务边学习」): a feature marked RightPane shows its
// native page in a column at the window's right; the left column and the page
// chosen there go on as they were. The page is made once and kept while the
// column is shut, so a round carries on.

const (
	// sideWidth is example.invalid's phone layout (max-w-md) with a little room.
	sideWidth = 420
	// sideMinContent is the least the page between the columns keeps, what
	// the narrowest window (900) leaves it beside the default left column: a
	// task's box and its buttons need it. A narrower window lays the right
	// column over the page instead (sideOverlays).
	sideMinContent = 580
)

// defaultSidePaneFile is ~/.config/heya/side-pane, next to the nav width.
func defaultSidePaneFile() string {
	home, err := os.UserHomeDir()
	if err != nil {
		return ""
	}
	return filepath.Join(home, ".config", flavor.ConfigDir(), "side-pane")
}

// sideWindowPrefix marks the feature as shown in a window of its own
//. A file with the bare feature name is the right column, as every
// run before this one wrote it.
const sideWindowPrefix = "window:"

// parseSidePane is the feature and whether it was shown in its own window.
func parseSidePane(s string) (string, bool) {
	if name, ok := strings.CutPrefix(s, sideWindowPrefix); ok {
		return strings.TrimSpace(name), true
	}
	return s, false
}

// loadSidePane opens the column the last run left open; it sets the
// default file first (left "" until here to keep main.go short).
func (a *App) loadSidePane() {
	if a.sidePaneFile == "" {
		a.sidePaneFile = defaultSidePaneFile()
	}
	if a.sidePaneFile == "" {
		return
	}
	data, err := os.ReadFile(a.sidePaneFile)
	if err != nil {
		return
	}
	name, window := parseSidePane(strings.TrimSpace(string(data)))
	if f, ok := featureNamed(name); ok && f.RightPane && f.New != nil {
		a.apps.side = f.Name
		a.apps.sideWindow = window
	}
}

// saveSidePane keeps which column is open and how; a failed save only means
// the next start opens none.
func (a *App) saveSidePane() {
	if a.sidePaneFile == "" {
		return
	}
	if a.apps.side == "" {
		_ = os.Remove(a.sidePaneFile)
		return
	}
	contents := a.apps.side + "\n"
	if a.apps.sideWindow {
		contents = sideWindowPrefix + a.apps.side + "\n"
	}
	if err := os.MkdirAll(filepath.Dir(a.sidePaneFile), 0o700); err != nil {
		return
	}
	tmp := a.sidePaneFile + ".tmp"
	if err := os.WriteFile(tmp, []byte(contents), 0o600); err != nil {
		return
	}
	if err := os.Rename(tmp, a.sidePaneFile); err != nil {
		_ = os.Remove(tmp)
	}
}

// toggleSide opens the feature's column, or shuts it when it is the one
// open. Opening gives its page the keyboard once; shutting keeps the page,
// hushed, for the next time. While the feature is in a window of its own
//, a click only brings that window to the front: going back to the
// column is its 放回右侧 button.
func (a *App) toggleSide(name string) {
	if a.apps.sideWindow {
		if a.apps.side == name {
			a.showSideWindow()
		}
		return
	}
	a.hideSide()
	if a.apps.side == name {
		a.apps.side = ""
		a.narrowAfterSide()
	} else {
		a.apps.side = name
	}
	a.saveSidePane()
}

// sideOverlays says the window is too narrow for both columns and a page
// between them: the right column lies over the page's right part instead
// of squeezing it (the task's box and buttons keep their width).
func (a *App) sideOverlays(windowWidth float32) bool {
	return windowWidth-a.navWidth()-sideWidth < sideMinContent
}

// sideShown is the feature whose column shows now: open, served by heya, and
// not in a window of its own.
func (a *App) sideShown() (string, bool) {
	if a.apps.side == "" || a.apps.sideWindow {
		return "", false
	}
	for _, f := range shownFeatures(a.apps.names) {
		if f.Name == a.apps.side && f.RightPane && f.New != nil {
			return f.Name, true
		}
	}
	return "", false
}

// hideSide tells the column's page it left the screen (the column shut, the
// window hidden or closed), so a sentence read aloud stops.
func (a *App) hideSide() {
	if !a.apps.sideShowing {
		return
	}
	a.apps.sideShowing = false
	if page := a.apps.pages[a.apps.side]; page != nil {
		page.Hidden()
	}
}

// sidePane is the right column, in the row with the two others; over the
// page between them when the window is narrow.
func (a *App) sidePane(c *ui.Context) {
	name, ok := a.sideShown()
	if !ok {
		return
	}
	f, _ := featureNamed(name)
	p := kit.Colors(c.Theme().Dark)
	w, _ := c.Size()
	pane := ui.Column(c).Width(sideWidth).FillHeight().Background(p.Ground).BorderWidth(0, 0, 0, 1).BorderColor(p.Line)
	if a.sideOverlays(w) {
		pane.Absolute().Top(0).Right(0).Bottom(0).Shadow(-8, 0, 24, 0, kit.ShadowColor(p, 0.16))
	}
	pane.Children(func() {
		ui.Row(c).FillWidth().Padding(8, 10, 8, 14).Gap(8).AlignItems(ui.Center).BorderWidth(0, 0, 1, 0).BorderColor(p.Line).Children(func() {
			ui.Icon(c, f.Icon).FontSize(14).TextColor(p.Ink2)
			ui.Text(c, f.Title()).FontSize(kit.FontBody).Bold().TextColor(p.InkStrong)
			ui.Spacer(c)
			// A page of its own can be moved out to a separate window.
			// The website's demo has no windows, so it shows no such button.
			if !a.web {
				open := ui.ButtonBase(c).Padding(4, 6).Radius(6).Label(locales.SideWindowOpen()).Tooltip(locales.SideWindowOpen())
				if open.Hovered() {
					open.Background(p.Card2)
				}
				open.Children(func() { ui.Icon(c, iconPopOut).FontSize(14).TextColor(p.Ink2) })
				if open.Clicked() {
					a.popOutSide(name)
				}
			}
			shut := ui.ButtonBase(c).Padding(4, 8).Radius(6).Tooltip(locales.SideCloseColumn(f.Title()))
			if shut.Hovered() {
				shut.Background(p.Card2)
			}
			shut.Children(func() { ui.Text(c, locales.SideClose()).FontSize(kit.FontBody).TextColor(p.Ink2) })
			if shut.Clicked() {
				a.toggleSide(name)
			}
		})
		if a.apps.side != name || a.apps.sideWindow { // shut or moved out just now
			return
		}
		page := a.appPage(name)
		if page == nil {
			return
		}
		if !a.apps.sideShowing {
			a.apps.sideShowing = true
			page.Shown()
			if a.sideOverlays(w) {
				// After this frame: the column comes out beside the page.
				a.uiUpdate(a.widenForSide)
			}
		}
		ui.Column(c).Grow(1).FillWidth().Children(func() { page.View(c, featureColors(c)) })
	})
}
