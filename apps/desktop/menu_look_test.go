package main

import (
	"math"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
)

// menuTest is a task row's menu, open on the main window.
func menuTest(t *testing.T) (*testApp, *ui.Tester, *testAPI) {
	t.Helper()
	api := &testAPI{tasks: []heyaapi.Task{{ID: 2, Title: "要置顶的任务", Status: "running", CreatedAt: at(-5)}}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.waitUntil(t, "读到任务", func(s appstate.Snapshot) bool { return len(s.Tasks) == 1 })
	tt := h.main(t)
	tt.Frame()
	return h, tt, api
}

// rowAt is the color of the line through y, from x0 to x1, in DIPs.
func rowColors(tt *ui.Tester, x0, x1, y float32) [][3]uint8 {
	img := tt.Image()
	scale := float32(img.Bounds().Dx()) / 1120
	var out [][3]uint8
	for x := x0; x < x1; x++ {
		px := img.RGBAAt(int(x*scale), int(y*scale))
		out = append(out, [3]uint8{px.R, px.G, px.B})
	}
	return out
}

func anyNear(line [][3]uint8, c ui.Color) bool {
	for _, px := range line {
		if near(px[0], px[1], px[2], c) {
			return true
		}
	}
	return false
}

// TestMenuLooksAndMovesAsTheSystems: the item under the pointer lies on
// the soft hover color, not the accent, and on none once the pointer
// leaves the items; a click
// blinks the item and acts only then, and the menu fades out after.
func TestMenuLooksAndMovesAsTheSystems(t *testing.T) {
	h, tt, api := menuTest(t)
	if err := tt.RightClick("要置顶的任务"); err != nil {
		t.Fatal(err)
	}
	tt.Advance(300 * time.Millisecond) // faded in
	item, ok := tt.Find("置顶")
	if !ok {
		t.Fatalf("no menu: %q", tt.Texts())
	}
	y := item.Y + item.H/2
	tt.Move(item.X+item.W/2, y)
	tt.Frame()
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		saveShot(t, tt, filepath.Join(dir, "pin-menu.png"))
	}
	p := kit.Colors(false)
	line := rowColors(tt, item.X-4, item.X+item.W, y)
	if anyNear(line, p.Accent) {
		t.Fatal("the highlight is the accent")
	}
	if !anyNear(line, p.Hover) {
		t.Fatal("the item under the pointer is not on the hover color")
	}
	if item.H > 26 {
		t.Fatalf("an item %v high, the system's are about 22", item.H)
	}

	// Off the items, nothing is highlighted.
	tt.Move(item.X+item.W/2, y+120)
	tt.Frame()
	if anyNear(rowColors(tt, item.X-4, item.X+item.W, y), p.Hover) {
		t.Fatal("the highlight stays with the pointer away")
	}

	// A click acts once the item blinked, then the menu goes.
	tt.Move(item.X+item.W/2, y)
	tt.Frame()
	tt.ClickAt(item.X+item.W/2, y)
	tt.Frame()
	api.mu.Lock()
	pinnedAtOnce := api.tasks[0].Pinned
	api.mu.Unlock()
	if pinnedAtOnce {
		t.Fatal("it acted before the item blinked")
	}
	tt.Advance(kit.MenuBlink)
	h.waitUntil(t, "置顶", pinnedIs(2, true))
	tt.Advance(kit.MenuFadeOut + 50*time.Millisecond)
	if hasLabel(tt, "置顶") || hasLabel(tt, "取消置顶") {
		t.Fatalf("the menu stays: %q", tt.Texts())
	}

	// The window's theme is as it was.
	var radius float32
	ui.NewTester(func(c *ui.Context) {
		kit.UsePalette(c)
		kit.MenuOn(c, ui.Text(c, "words"), func(m *kit.Menu) { m.Item("Copy").Chosen() })
		radius = c.Theme().Radius
	}, 200, 100).Frame()
	if radius != 10 {
		t.Fatalf("window radius %v after the menu", radius)
	}
}

// TestMenuChoosesWhereTheHeldButtonLetsGo: pressing the secondary button
// opens the menu, and letting it go over an item chooses it, as on macOS;
// let go where it opened, the menu stays.
func TestMenuChoosesWhereTheHeldButtonLetsGo(t *testing.T) {
	h, tt, _ := menuTest(t)
	row, ok := tt.Find("要置顶的任务")
	if !ok {
		t.Fatal("no row")
	}
	x, y := row.X+row.W/2, row.Y+row.H/2
	tt.PressButton(1, x, y)
	tt.Advance(300 * time.Millisecond)
	tt.ReleaseButton(1, x, y)
	tt.Frame()
	item, ok := tt.Find("置顶")
	if !ok {
		t.Fatalf("a click where it opened closed it: %q", tt.Texts())
	}
	tt.Key(0, ui.KeyEscape)
	tt.Advance(300 * time.Millisecond)

	tt.PressButton(1, x, y)
	tt.Advance(300 * time.Millisecond)
	item, _ = tt.Find("置顶")
	tt.Move(item.X+item.W/2, item.Y+item.H/2)
	tt.Frame()
	tt.ReleaseButton(1, item.X+item.W/2, item.Y+item.H/2)
	tt.Frame()
	tt.Advance(kit.MenuBlink)
	h.waitUntil(t, "置顶", pinnedIs(2, true))
}

func near(r, g, b uint8, c ui.Color) bool {
	c = c.SRGB()
	d := func(v, w uint8) float64 { return math.Abs(float64(v) - float64(w)) }
	return d(r, c.R) < 4 && d(g, c.G) < 4 && d(b, c.B) < 4
}

// mustChoose clicks the item labeled label of the menu shown, and lets
// the clock run past its blink and the menu's fading out.
func mustChoose(t *testing.T, tt *ui.Tester, label string) {
	t.Helper()
	mustClick(t, tt, label)
	tt.Advance(kit.MenuBlink + kit.MenuFadeOut + 20*time.Millisecond)
}
