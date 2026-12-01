package main

import (
	"context"
	"net/http"
	hostui "heya/apps/desktop/internal/ui"
	"heya/apps/desktop/locales"
	"slices"
	"strings"
	"time"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/features"
	"heya/apps/desktop/internal/features/english"
	"heya/apps/desktop/internal/ui/kit"
)

// The Apps group (docs/design/app.md「功能模块」,; 「我们 mac
// app 也要支持」): the feature modules built into Heya that heya on this Mac
// also serves. The shell names a feature only here; where its row and page
// go is the feature's own say (Top, RightPane).
var featureList = []features.Feature{english.Feature}

const selAppPrefix = "app:"

func appSel(name string) string { return selAppPrefix + name }

// appsView is the group's state, owned by the main thread: which features heya
// serves, each one's page once opened, and the one on screen.
type appsView struct {
	names   []string
	asked   bool
	online  bool // as last seen: each time heya is back, it is asked again
	link    int  // counts the times heya came back; an answer from before is dropped
	busy    bool // one question at a time
	retryAt time.Time
	pages   map[string]features.Page
	shown   string
	// side is the feature open in the column at the window's right,
	// "" none; kept across restarts in sidePaneFile. Its page is the same
	// native page as in the main pane (pages), made once and kept while the
	// column is shut; sideShowing says it is on screen now. sideWindow is
	// the page shown in a window of its own instead (also remembered in the
	// file), sideWinShown that it is on screen there, and sideReturning that
	// its window is closing to go back to the column.
	side          string
	sideShowing   bool
	sideWindow    bool
	sideWinShown  bool
	sideReturning bool
	// sideZoom is that window's zoom, 0 until read from its file.
	sideZoom float32
	// sideWinW and sideWinH are that window's size in the last frame, for
	// how far its zoom can go.
	sideWinW, sideWinH float32
	// widened is how opening the column grew the window, undone
	// when it shuts; nil when it did not.
	widened *sideWidening
	// widenLater: the column showed while the window was full screen or
	// zoomed; leaving full screen widens it then.
	widenLater bool
}

// shownFeatures are those built in and served by heya, in the registry's order.
func shownFeatures(names []string) []features.Feature {
	var out []features.Feature
	for _, f := range featureList {
		for _, name := range names {
			if f.Name == name {
				out = append(out, f)
				break
			}
		}
	}
	return out
}

func featureNamed(name string) (features.Feature, bool) {
	for _, f := range featureList {
		if f.Name == name {
			return f, true
		}
	}
	return features.Feature{}, false
}

// askApps reads which features heya serves each time it comes online, as a
// restarted heya may serve new ones. Failed reads retry a minute later.
// A question still out when heya comes back is let finish and its answer
// dropped, then heya is asked again, so a late answer never undoes a newer one.
func (a *App) askApps(s appstate.Snapshot) {
	online := s.Connection.Online()
	if online && !a.apps.online {
		a.apps.link++
		a.apps.asked, a.apps.retryAt = false, time.Time{}
	}
	a.apps.online = online
	if a.apps.asked || a.apps.busy || !online || a.now().Before(a.apps.retryAt) {
		return
	}
	a.apps.asked, a.apps.busy = true, true
	link := a.apps.link
	ctx := a.context()
	a.run(func() {
		names, err := a.state.PluginNames(ctx)
		a.uiUpdate(func() {
			a.apps.busy = false
			if link != a.apps.link {
				a.apps.asked = false
				return
			}
			switch {
			case err == nil:
				a.apps.names = names
				for _, f := range shownFeatures(names) {
					if o, ok := a.appPage(f.Name).(features.Overlay); ok {
						o.Event("connected", nil)
					}
				}
			default:
				a.apps.asked, a.apps.retryAt = false, a.now().Add(time.Minute)
			}
		})
	})
}

// appSels are the Apps rows Up and Down walk to: those opening in the main
// pane. A right column's row only opens and shuts it, which walking the
// left column must not do.
func (a *App) appSels(top bool) []string {
	var out []string
	for _, f := range shownFeatures(a.apps.names) {
		if f.Top == top && !f.RightPane {
			out = append(out, appSel(f.Name))
		}
	}
	return out
}

// appsGroup is the left column's Apps group: the features marked Top under
// New task and 要事 (top true), the others after Review.
func (a *App) appsGroup(c *ui.Context, s appstate.Snapshot, top bool) {
	if !top {
		a.askApps(s)
	}
	var shown []features.Feature
	for _, f := range shownFeatures(a.apps.names) {
		if f.Top == top {
			shown = append(shown, f)
		}
	}
	if len(shown) == 0 {
		return
	}
	p := kit.Colors(c.Theme().Dark)
	if !top {
		navHeading(c, kit.IconList, locales.AppsGroup(), len(shown))
	}
	navList(c, func() {
		for i, f := range shown {
			if i > 0 {
				kit.NavRule(c)
			}
			var row ui.Element
			if f.RightPane {
				row = kit.InsetRing(ui.ButtonBase(c).FillWidth().Padding(10, 12), 8)
				switch {
				case a.apps.side == f.Name:
					row.Background(navChosen(p))
				case row.Hovered():
					row.Background(p.Card2)
				}
			} else {
				row = a.navRow(c, appSel(f.Name))
			}
			row.Children(func() {
				ui.Row(c).Gap(10).AlignItems(ui.Center).Grow(1).Children(func() {
					navIcon(c, f.Icon, false)
					ui.Column(c).Gap(2).Grow(1).Children(func() {
						ui.Text(c, f.Title()).FontSize(kit.FontBody).TextColor(p.Ink)
						ui.Text(c, f.Detail()).FontSize(kit.FontBody).TextColor(p.Ink3).SingleLine()
					})
					if f.Name == a.sideShortcutFeature() {
						shortcutChip(c, shortcutSymbols(a.shortcut("english")))
					}
					if f.RightPane {
						hint := locales.AppsOpensRight()
						switch {
						case a.apps.side == f.Name && a.apps.sideWindow:
							hint = locales.AppsWindowHint()
						case a.apps.side == f.Name:
							hint = locales.AppsCloseHint()
						}
						ui.Icon(c, iconSidePane).FontSize(14).TextColor(p.Ink3).Tooltip(hint)
					}
				})
			})
			if row.Clicked() {
				if f.RightPane {
					a.toggleSide(f.Name)
				} else {
					a.selectApp(f.Name)
				}
			}
		}
	})
}

func (a *App) selectApp(name string) {
	if f, ok := featureNamed(name); ok && f.RightPane {
		a.toggleSide(name)
		return
	}
	a.needsReport = 0
	defer a.updateTray()
	a.state.ShowTerminal("")
	a.clearTaskTerminalError()
	a.sel, a.selCard, a.cardFocusKey, a.arrowed = appSel(name), "", "", false
	a.state.CloseTaskView()
	if page := a.appPage(name); page != nil {
		page.Shown()
	}
}

// pluginContext is a feature's way through heya to its service.
func (a *App) pluginContext(name string) features.Context {
	return features.Context{
		Get: func(ctx context.Context, path string) ([]byte, error) {
			return a.state.Plugin(ctx, http.MethodGet, name, path, nil)
		},
		Post: func(ctx context.Context, path string, body []byte) ([]byte, error) {
			return a.state.Plugin(ctx, http.MethodPost, name, path, body)
		},
		Run:    a.run,
		Update: a.uiUpdate,
		Open:   func() { a.openFeature(name) },
		// The page has the keys in the main window and in a window of its
		// own; not in Settings or a flyout.
		WindowKey: a.windowHasKeys,
		Present:   hostui.Present,
		InputIdle: hostui.InputIdle,
	}
}

// openFeature shows a feature's page: its right column, or the main pane.
func (a *App) openFeature(name string) {
	f, ok := featureNamed(name)
	if !ok {
		return
	}
	if !f.RightPane {
		a.sel = appSel(name)
		return
	}
	if a.apps.sideWindow {
		if a.apps.side == name {
			a.showSideWindow()
		}
		return
	}
	if a.apps.side != name {
		a.toggleSide(name)
	}
}

// featureEvent hands a live frame to the pages that hear it, making
// the page if it was never opened; a feature heya does not serve hears none.
func (a *App) featureEvent(name string, data []byte) {
	a.uiUpdate(func() {
		for _, f := range shownFeatures(a.apps.names) {
			if !slices.Contains(f.Events, name) {
				continue
			}
			if o, ok := a.appPage(f.Name).(features.Overlay); ok {
				o.Event(name, data)
			}
		}
	})
}

// featureOverlays draws the feature pages' window overlays, over everything.
// A page shown in a window of its own  draws its overlay there, not
// here: one page is drawn in one place.
func (a *App) featureOverlays(c *ui.Context) {
	for _, f := range shownFeatures(a.apps.names) {
		if a.apps.sideWindow && f.Name == a.apps.side {
			continue
		}
		if o, ok := a.apps.pages[f.Name].(features.Overlay); ok {
			o.Overlay(c.Key("overlay-"+f.Name), featureColors(c))
		}
	}
}

// appPage is the feature's page, made the first time it is opened and kept
// for the App's run, so a visit carries on where it was.
func (a *App) appPage(name string) features.Page {
	if page, ok := a.apps.pages[name]; ok {
		return page
	}
	f, ok := featureNamed(name)
	if !ok || f.New == nil {
		return nil
	}
	if a.apps.pages == nil {
		a.apps.pages = map[string]features.Page{}
	}
	page := f.New(a.pluginContext(name))
	a.apps.pages[name] = page
	return page
}

// followApps tells the page left that it is: its reading stops.
func (a *App) followApps() {
	if a.apps.shown != "" && a.sel != appSel(a.apps.shown) {
		a.hideApp()
	}
	if name, ok := strings.CutPrefix(a.sel, selAppPrefix); ok {
		a.apps.shown = name
	}
}

// hideApp tells the page on screen it no longer is: the window hidden,
// minimized or closed, the pairing page in its place, or another page chosen.
// The right column's page goes quiet too; it is heard again when it shows.
func (a *App) hideApp() {
	if page := a.apps.pages[a.apps.shown]; page != nil {
		page.Hidden()
	}
	a.apps.shown = ""
	a.hideSide()
}

func (a *App) appPane(c *ui.Context) {
	name := strings.TrimPrefix(a.sel, selAppPrefix)
	page := a.apps.pages[name]
	if page == nil {
		ui.Text(c, locales.AppsMissing()).Padding(24)
		return
	}
	page.View(c, featureColors(c))
}

func featureColors(c *ui.Context) features.Colors {
	p := kit.Colors(c.Theme().Dark)
	return features.Colors{
		Ground: p.Ground, Card: p.Card, Line: p.Line, ButtonLine: p.ButtonLine,
		Ink: p.Ink, InkStrong: p.InkStrong, Ink2: p.Ink2, Ink3: p.Ink3,
		Accent: p.Accent, OnAccent: p.OnAccent, Danger: p.Danger,
		Card2: p.Card2, Nav: p.Nav, Online: p.Online, Amber: p.Amber,
	}
}

var iconSidePane = ui.MustParseSVG([]byte(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="4.5" width="17" height="15" rx="2"/><path d="M14.5 4.5v15"/></svg>`))

// iconPopOut is the column's open-in-a-window button: a page with
// its top-right corner leaving.
var iconPopOut = ui.MustParseSVG([]byte(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="6.5" width="12" height="14" rx="2"/><path d="M13 3.5h7.5V11"/><path d="M20.5 3.5 13 11"/></svg>`))

func (a *App) featureOffset(c *ui.Context) (float32, float32) {
	for _, f := range shownFeatures(a.apps.names) {
		if a.apps.sideWindow && f.Name == a.apps.side {
			continue // its own window moves for it
		}
		if x, y := a.featureOffsetOf(c, f.Name); x != 0 || y != 0 {
			return x, y
		}
	}
	return 0, 0
}

// featureOffsetOf is one page's overlay motion, drawn in the window that
// shows it.
func (a *App) featureOffsetOf(c *ui.Context, name string) (float32, float32) {
	if o, ok := a.apps.pages[name].(features.OverlayMotion); ok {
		return o.OverlayOffset(c)
	}
	return 0, 0
}

// featureServed says heya serves the feature now.
func (a *App) featureServed(name string) bool {
	for _, f := range shownFeatures(a.apps.names) {
		if f.Name == name {
			return true
		}
	}
	return false
}

// windowHasKeys says the main window or the feature window has the keyboard
//: a feature's shortcuts work in either.
func (a *App) windowHasKeys() bool {
	a.mu.Lock()
	main, side := a.win, a.sideWin
	a.mu.Unlock()
	return (main != nil && main.IsFocused()) || (side != nil && side.IsFocused())
}
