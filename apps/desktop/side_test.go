package main

import (
	"errors"
	"math"
	"os"
	"slices"
	"strings"
	"testing"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/audio"
	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/features"
)

// English sits under New task and 要事 and opens
// in a column at the window's right, the task chosen on the left staying as
// it is; a second click shuts it. Whether it is open survives a restart.
func TestSidePaneOpensBesideTheTask(t *testing.T) {
	api := &testAPI{plugins: []string{"english"}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	tt := h.main(t)
	tt.Frame()
	texts := tt.Texts()
	english, tasks := slices.Index(texts, "English"), slices.Index(texts, "任务")
	if english < 0 || tasks < 0 || english > tasks {
		t.Fatalf("English isn't above Tasks: %q", texts)
	}
	if slices.Contains(h.a.navOrder(h.a.state.Snapshot()), appSel("english")) {
		t.Fatal("walking the column would open and shut the right column")
	}
	sel := h.a.sel
	mustClick(t, tt, "English")
	tt.Frame()
	if h.a.apps.side != "english" || h.a.sel != sel {
		t.Fatal(h.a.apps.side, h.a.sel)
	}
	mustLabel(t, tt, "自由练") // the native page, its entry card
	mustLabel(t, tt, "关闭")
	if data, err := os.ReadFile(h.a.sidePaneFile); err != nil || strings.TrimSpace(string(data)) != "english" {
		t.Fatal(string(data), err)
	}

	again := newTestApp(t, &testAPI{plugins: []string{"english"}}, true)
	again.a.sidePaneFile = h.a.sidePaneFile
	again.a.loadSidePane()
	if again.a.apps.side != "english" {
		t.Fatal("the open column was forgotten on restart")
	}

	mustClick(t, tt, "English")
	tt.Frame()
	if h.a.apps.side != "" || hasLabel(tt, "关闭") {
		t.Fatal("a second click didn't shut it")
	}
	if _, err := os.Stat(h.a.sidePaneFile); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("shut, yet kept open for the next start", err)
	}
}

// A column open for a feature heya doesn't serve (yet) shows nothing.
func TestSidePaneWaitsForHeya(t *testing.T) {
	h := newTestApp(t, &testAPI{}, true)
	h.waitReady(t)
	h.a.apps.side = "english"
	tt := h.main(t)
	tt.Frame()
	if hasLabel(tt, "关闭") {
		t.Fatal("a column for a feature heya doesn't serve")
	}
}

// The window too narrow for three columns lays the right one over the page
// in the middle rather than squeezing a task's page.
func TestSidePaneOverlaysWhenNarrow(t *testing.T) {
	h := newTestApp(t, &testAPI{}, true)
	if h.a.sideOverlays(1440) {
		t.Fatal("a wide window has room for all three")
	}
	if !h.a.sideOverlays(1120) || !h.a.sideOverlays(900) {
		t.Fatal("a task's box squeezed under 580")
	}
	h.a.navW = navWidthMax
	if !h.a.sideOverlays(1440) {
		t.Fatal("a wide left column leaves no room")
	}
}

// Opening the column grows a narrow window to the right by what it needs
// (the column no longer covers the task), held inside the screen.
func TestSideGrowsTheWindow(t *testing.T) {
	r := func(x, y, w, h int) mygo.Rectangle { return mygo.Rectangle{X: x, Y: y, Width: w, Height: h} }
	work := r(0, 25, 1800, 1100)
	need := 260 + sideWidth + sideMinContent
	frame, content := r(100, 50, 1180, 800), r(100, 78, 1180, 772)
	got, ok := sideGrownBounds(frame, content, need, work)
	if !ok || got != r(100, 50, frame.Width+need-1180, 800) {
		t.Fatal("grows rightward by the shortfall", got, ok)
	}
	got, _ = sideGrownBounds(r(1000, 50, 1180, 800), content, need, work)
	if got.X+got.Width != 1800 || got.Width != frame.Width+need-1180 {
		t.Fatal("at the screen's right edge it moves left instead", got)
	}
	got, ok = sideGrownBounds(frame, content, need, r(0, 25, 1200, 800))
	if !ok || got != r(0, 50, 1200, 800) {
		t.Fatal("a small screen gives what it has", got, ok)
	}
	if _, ok := sideGrownBounds(r(0, 50, 1400, 800), r(0, 78, need, 772), need, work); ok {
		t.Fatal("a wide window is left as it is")
	}
	if _, ok := sideGrownBounds(r(0, 50, 1200, 800), r(0, 78, 1200, 772), need, r(0, 25, 1200, 800)); ok {
		t.Fatal("a window filling the screen can't grow")
	}
}

// File > English (⌘E) opens and shuts the right column.
func TestSideShortcut(t *testing.T) {
	h := newTestApp(t, &testAPI{plugins: []string{"english"}}, true)
	h.waitReady(t)
	tt := h.main(t)
	tt.Frame()
	var item *mygo.MenuItem
	for _, m := range h.a.menuItems(false) {
		for _, s := range m.Submenu {
			if s.Label == "English" {
				item = s
			}
		}
	}
	if item == nil || item.Accelerator != "CmdOrCtrl+E" {
		t.Fatal("no English item on ⌘E", item)
	}
	h.a.toggleRightPane()
	if h.a.apps.side != "english" {
		t.Fatal("⌘E didn't open it")
	}
	h.a.toggleRightPane()
	if h.a.apps.side != "" {
		t.Fatal("⌘E didn't shut it")
	}
}

// sideWindowPage counts Shown/Hidden, so a page moved between the column and
// its own window is known to be shown in one place at a time.
type sideWindowPage struct{ shown, hidden int }

func (p *sideWindowPage) View(*ui.Context, features.Colors) {}
func (p *sideWindowPage) Shown()                            { p.shown++ }
func (p *sideWindowPage) Hidden()                           { p.hidden++ }

// The column's pop-out button moves English to a window of its own: the
// column shuts (giving the main window its width back), the page is shown
// in the window, and the choice is kept for the next start.
func TestSidePanePopsOutToAWindow(t *testing.T) {
	api := &testAPI{plugins: []string{"english"}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	tt := h.main(t)
	tt.Frame()
	mustClick(t, tt, "English")
	tt.Frame()
	mustClick(t, tt, "在独立窗口打开")
	tt.Frame()
	if h.a.apps.side != "english" || !h.a.apps.sideWindow || h.a.apps.sideShowing {
		t.Fatalf("the column didn't give way to the window: %q window=%v column=%v",
			h.a.apps.side, h.a.apps.sideWindow, h.a.apps.sideShowing)
	}
	if hasLabel(tt, "关闭") {
		t.Fatal("the column is still drawn beside the window")
	}
	if data, err := os.ReadFile(h.a.sidePaneFile); err != nil || strings.TrimSpace(string(data)) != "window:english" {
		t.Fatalf("the window mode wasn't kept: %q %v", string(data), err)
	}
	win := ui.NewTester(h.a.sideWindowView, 440, 820)
	win.Frame()
	if !h.a.apps.sideWinShown {
		t.Fatal("the page wasn't shown in the window")
	}
	mustLabel(t, win, "放回右侧")
}

// A window left open is opened there at the next start; a bare feature name
// in an older file still means the right column.
func TestSidePaneRemembersWindowOrColumn(t *testing.T) {
	h := newTestApp(t, &testAPI{plugins: []string{"english"}}, true)
	if err := os.WriteFile(h.a.sidePaneFile, []byte("window:english\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	h.a.loadSidePane()
	if h.a.apps.side != "english" || !h.a.apps.sideWindow {
		t.Fatalf("the window wasn't remembered: %q %v", h.a.apps.side, h.a.apps.sideWindow)
	}
	if err := os.WriteFile(h.a.sidePaneFile, []byte("english\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	old := newTestApp(t, &testAPI{plugins: []string{"english"}}, true)
	old.a.sidePaneFile = h.a.sidePaneFile
	old.a.loadSidePane()
	if old.a.apps.side != "english" || old.a.apps.sideWindow {
		t.Fatalf("a bare name should be the column: %q %v", old.a.apps.side, old.a.apps.sideWindow)
	}
}

// 放回右侧 closes the window and shows the same page in the column again;
// Shown and Hidden follow it from one place to the other.
func TestSideWindowGoesBackToTheColumn(t *testing.T) {
	h := newTestApp(t, &testAPI{plugins: []string{"english"}}, true)
	h.waitReady(t)
	h.a.apps.names = []string{"english"}
	page := &sideWindowPage{}
	h.a.apps.pages = map[string]features.Page{"english": page}
	h.a.apps.side = "english"
	h.a.popOutSide("english")
	win := ui.NewTester(h.a.sideWindowView, 440, 820)
	win.Frame()
	if page.shown != 1 || page.hidden != 0 {
		t.Fatalf("shown %d hidden %d in the window", page.shown, page.hidden)
	}
	if err := win.Click("放回右侧"); err != nil {
		t.Fatalf("click 放回右侧: %v", err)
	}
	if page.hidden != 1 {
		t.Fatalf("leaving the window didn't hide the page: %d", page.hidden)
	}
	if h.a.apps.side != "english" || h.a.apps.sideWindow {
		t.Fatalf("put back left English elsewhere: %q %v", h.a.apps.side, h.a.apps.sideWindow)
	}
	tt := h.main(t)
	tt.Frame()
	if page.shown != 2 {
		t.Fatalf("the column didn't show the page again: %d", page.shown)
	}
	mustLabel(t, tt, "关闭")
	if data, err := os.ReadFile(h.a.sidePaneFile); err != nil || strings.TrimSpace(string(data)) != "english" {
		t.Fatalf("the column mode wasn't kept: %q %v", string(data), err)
	}
}

// Closing the window with its red button or ⌘W turns English off; it does
// not quietly return to the column.
func TestSideWindowCloseTurnsEnglishOff(t *testing.T) {
	h := newTestApp(t, &testAPI{plugins: []string{"english"}}, true)
	h.waitReady(t)
	h.a.apps.names = []string{"english"}
	h.a.apps.side = "english"
	h.a.popOutSide("english")
	win := ui.NewTester(h.a.sideWindowView, 440, 820)
	win.Frame()
	h.a.sideWindowClosed()
	if h.a.apps.side != "" || h.a.apps.sideWindow || h.a.apps.sideWinShown {
		t.Fatalf("closing the window left English somewhere: %q %v", h.a.apps.side, h.a.apps.sideWindow)
	}
	if _, err := os.Stat(h.a.sidePaneFile); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("closing the window kept it for the next start", err)
	}
}

// While English is in its own window, its left column row only brings that
// window to the front: no second copy in the column.
func TestSideWindowRowDoesNotOpenTheColumn(t *testing.T) {
	h := newTestApp(t, &testAPI{plugins: []string{"english"}}, true)
	h.waitReady(t)
	h.a.apps.side = "english"
	h.a.popOutSide("english")
	tt := h.main(t)
	tt.Frame()
	mustClick(t, tt, "English")
	tt.Frame()
	if h.a.apps.side != "english" || !h.a.apps.sideWindow {
		t.Fatalf("the row moved English out of its window: %q %v", h.a.apps.side, h.a.apps.sideWindow)
	}
	if hasLabel(tt, "关闭") {
		t.Fatal("the row opened a second copy in the column")
	}
}

// The website's demo has no windows, so the column shows no pop-out button
//: nothing new for the demo's missing-request walkthrough.
func TestSidePaneHasNoPopOutInTheWebDemo(t *testing.T) {
	h := newTestApp(t, &testAPI{plugins: []string{"english"}}, true)
	h.waitReady(t)
	h.a.web = true
	h.a.apps.side = "english"
	tt := h.main(t)
	tt.Frame()
	tt.Frame()
	if _, ok := tt.Find("在独立窗口打开"); ok {
		t.Fatal("the web demo shows a button that cannot open a window")
	}
	mustLabel(t, tt, "关闭")
}

// TestSideWindowShots draws the column with its pop-out button and English
// in its own window with 放回右侧, for the work order's screenshots.
func TestSideWindowShots(t *testing.T) {
	dir := os.Getenv("HEYA_SHOT")
	if dir == "" {
		t.Skip("HEYA_SHOT is not set")
	}
	api := &testAPI{plugins: []string{"english"}, plugin: func(method, _, path string, _ []byte) ([]byte, error) {
		switch {
		case method == "GET" && path == "/api/session":
			return []byte(`{"version":1,"session":null,"today":{"typed":1,"seconds":90,"streak":2}}`), nil
		}
		return nil, errors.New("not here")
	}}
	audio.SetVolume(0)
	t.Cleanup(func() { audio.SetVolume(1) })
	h := newTestApp(t, api, true)
	h.waitReady(t)
	main := ui.NewTester(h.a.mainView, 1440, 860)
	main.Frame()
	mustClick(t, main, "English")
	main.Frame()
	main.Frame()
	saveShot(t, main, dir+"/english-side-popout.png")
	mustClick(t, main, "在独立窗口打开")
	main.Frame()
	win := ui.NewTester(h.a.sideWindowView, 440, 820)
	win.Frame()
	win.Frame()
	saveShot(t, win, dir+"/english-side-window.png")
	h.a.setSideZoom(1.25)
	win.Frame()
	win.Frame()
	saveShot(t, win, dir+"/english-side-window-125.png")
	h.a.setSideZoom(1)
	big := ui.NewTester(h.a.sideWindowView, 1100, 900)
	big.Frame()
	big.Frame()
	saveShot(t, big, dir+"/english-side-window-wide.png")
	tall := ui.NewTester(h.a.sideWindowView, 900, 1400)
	tall.Frame()
	tall.Frame()
	saveShot(t, tall, dir+"/english-side-window-big.png")
	h.a.setSideZoom(2)
	small := ui.NewTester(h.a.sideWindowView, 440, 600)
	small.Frame()
	small.Frame()
	saveShot(t, small, dir+"/english-side-window-small-200.png")
	h.a.setSideZoom(1)
}

// Shutting the column from its own Close button leaves nothing to widen
//: the frame carries on past the click with the column shut.
func TestSideCloseButtonShuts(t *testing.T) {
	h := newTestApp(t, &testAPI{plugins: []string{"english"}}, true)
	h.waitReady(t)
	tt := h.main(t)
	tt.Frame()
	mustClick(t, tt, "English")
	tt.Frame()
	mustClick(t, tt, "关闭")
	tt.Frame()
	if h.a.apps.side != "" || h.a.apps.sideShowing || hasLabel(tt, "关闭") {
		t.Fatal("Close left the column showing", h.a.apps.side, h.a.apps.sideShowing)
	}
}

// The window zooms with ⌘+ ⌘- ⌘0 and its − 100% + in a few coarse steps,
// keeps the zoom in a file, stops at either end, and leaves keys without ⌘
// to the page.
func TestSideWindowZooms(t *testing.T) {
	h := newTestApp(t, &testAPI{plugins: []string{"english"}}, true)
	h.waitReady(t)
	h.a.apps.names = []string{"english"}
	h.a.apps.pages = map[string]features.Page{"english": &sideWindowPage{}}
	h.a.apps.side = "english"
	h.a.popOutSide("english")
	win := ui.NewTester(h.a.sideWindowView, 440, 820)
	win.Frame()
	mustLabel(t, win, "100%")
	kept := func() string {
		data, _ := os.ReadFile(h.a.sideZoomFile())
		return strings.TrimSpace(string(data))
	}
	win.Key(ui.Super, ui.KeyEqual)
	win.Frame()
	if h.a.sideZoom() != 1.25 || kept() != "1.25" {
		t.Fatalf("⌘= didn't zoom in a step: %v %q", h.a.sideZoom(), kept())
	}
	mustLabel(t, win, "116%")
	win.Key(ui.Super, ui.KeyMinus)
	win.Key(ui.Super, ui.KeyMinus)
	win.Frame()
	if h.a.sideZoom() != 1 {
		t.Fatalf("⌘- didn't stop at 100%%: %v", h.a.sideZoom())
	}
	win.Key(0, ui.KeyEqual)
	win.Frame()
	if h.a.sideZoom() != 1 {
		t.Fatalf("a bare = zoomed: %v", h.a.sideZoom())
	}
	for range 10 {
		if err := win.Click("放大（⌘+）"); err != nil {
			break // greyed out once the window has no room for more
		}
		win.Frame()
	}
	// 440 wide leaves the page 380 at 1.16: 125% already shows that much.
	if h.a.sideZoom() != 1.25 || kept() != "1.25" {
		t.Fatalf("zoom in didn't stop where the window has room: %v %q", h.a.sideZoom(), kept())
	}
	win.Key(ui.Super, ui.KeyEqual)
	win.Frame()
	if h.a.sideZoom() != 1.25 {
		t.Fatalf("⌘= went past the window's room: %v", h.a.sideZoom())
	}
	again := newTestApp(t, &testAPI{plugins: []string{"english"}}, true)
	again.a.sidePaneFile = h.a.sidePaneFile
	if again.a.sideZoom() != 1.25 {
		t.Fatalf("the zoom wasn't kept: %v", again.a.sideZoom())
	}
	if err := win.Click("回到 100%（⌘0）"); err != nil {
		t.Fatal(err)
	}
	win.Frame()
	if h.a.sideZoom() != 1 {
		t.Fatalf("the percentage didn't go back to 100%%: %v", h.a.sideZoom())
	}
	if err := os.WriteFile(h.a.sideZoomFile(), []byte("0.9\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	bad := newTestApp(t, &testAPI{plugins: []string{"english"}}, true)
	bad.a.sidePaneFile = h.a.sidePaneFile
	if bad.a.sideZoom() != 1 {
		t.Fatalf("a zoom not on a step should be 100%%: %v", bad.a.sideZoom())
	}
}

// A window dragged bigger zooms the page up with it: by the smaller of the
// two ratios, never below the page's own size, at most sideFitMax.
func TestSideWindowFitsItsSize(t *testing.T) {
	for _, tc := range []struct{ w, h, want float32 }{
		{440, 820, 1}, {460, 820, 1}, {920, 1200, sideFitMax}, {1400, 600, 1}, {690, 1230, 1.5}, {1100, 900, 1.5}, {4000, 4000, sideFitMax},
	} {
		if got := sideFit(tc.w, tc.h); got != tc.want {
			t.Errorf("sideFit(%v, %v) = %v, want %v", tc.w, tc.h, got, tc.want)
		}
	}
}

// However zoomed, the page keeps the column's room in a small window and
// never shows under 100%.
func TestSideZoomKeepsRoomInASmallWindow(t *testing.T) {
	for _, tc := range []struct{ chosen, w, h, want float32 }{
		{1, 380, 480, 1}, {2, 380, 480, 1}, {2, 440, 600, 440.0 / 380}, {2, 760, 960, 2}, {1, 760, 960, 1.6}, {1.25, 1600, 1000, 1000.0 / 480}, {1, 1600, 1000, 1000.0 / 600},
	} {
		if got := sideZoomFor(tc.chosen, tc.w, tc.h); math.Abs(float64(got-tc.want)) > 0.001 {
			t.Errorf("sideZoomFor(%v, %v, %v) = %v, want %v", tc.chosen, tc.w, tc.h, got, tc.want)
		}
	}
}

// In a small window a big step says what it shows, and − shows smaller at once.
func TestSideZoomSmallWindowSaysWhatItShows(t *testing.T) {
	h := newTestApp(t, &testAPI{plugins: []string{"english"}}, true)
	h.waitReady(t)
	h.a.apps.names = []string{"english"}
	h.a.apps.pages = map[string]features.Page{"english": &sideWindowPage{}}
	h.a.apps.side = "english"
	h.a.popOutSide("english")
	h.a.setSideZoom(2) // chosen in a bigger window
	win := ui.NewTester(h.a.sideWindowView, 440, 600)
	win.Frame()
	win.Frame()
	mustLabel(t, win, "116%")
	win.Key(ui.Super, ui.KeyMinus)
	win.Frame()
	win.Frame()
	if h.a.sideZoom() != 1 {
		t.Fatalf("− didn't show smaller at once: %v", h.a.sideZoom())
	}
	mustLabel(t, win, "100%")
}

// ⌘E with English in its own window puts it back in the column; again shuts
// it.
func TestSideWindowShortcutCycles(t *testing.T) {
	h := newTestApp(t, &testAPI{plugins: []string{"english"}}, true)
	h.waitReady(t)
	h.a.apps.names = []string{"english"}
	h.a.apps.pages = map[string]features.Page{"english": &sideWindowPage{}}
	h.a.apps.side = "english"
	h.a.popOutSide("english")
	h.a.openSideToggle()
	if h.a.apps.side != "english" || h.a.apps.sideWindow {
		t.Fatalf("⌘E didn't put English back in the column: %q %v", h.a.apps.side, h.a.apps.sideWindow)
	}
	h.a.openSideToggle()
	if h.a.apps.side != "" {
		t.Fatalf("⌘E again didn't shut English: %q", h.a.apps.side)
	}
	h.a.openSideToggle()
	if h.a.apps.side != "english" || h.a.apps.sideWindow {
		t.Fatalf("⌘E once more didn't open the column: %q %v", h.a.apps.side, h.a.apps.sideWindow)
	}
}
