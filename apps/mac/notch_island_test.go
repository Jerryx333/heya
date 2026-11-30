package main

import (
	"path/filepath"
	"testing"

	"github.com/egoist/mygo"
)

func TestNotchDisplayAndBounds(t *testing.T) {
	builtIn := mygo.Display{
		ID: 1, Internal: true,
		Bounds:   mygo.Rectangle{X: -1512, Y: 200, Width: 1512, Height: 982},
		WorkArea: mygo.Rectangle{X: -1512, Y: 238, Width: 1512, Height: 910},
	}
	external := mygo.Display{
		ID: 2, Primary: true,
		Bounds:   mygo.Rectangle{Width: 1920, Height: 1080},
		WorkArea: mygo.Rectangle{Y: 24, Width: 1920, Height: 1040},
	}
	unavailable := external
	unavailable.WorkArea = mygo.Rectangle{}
	for _, tc := range []struct {
		name                     string
		displays                 []mygo.Display
		id                       int64
		compact, hover, expanded mygo.Rectangle
	}{
		{"built in only", []mygo.Display{builtIn}, 1,
			mygo.Rectangle{X: -960, Y: 200, Width: 408, Height: 38},
			mygo.Rectangle{X: -1016, Y: 200, Width: 520, Height: 38},
			mygo.Rectangle{X: -1036, Y: 200, Width: 560, Height: 218}},
		{"external only", []mygo.Display{external}, 2,
			mygo.Rectangle{X: 756, Width: 408, Height: 24},
			mygo.Rectangle{X: 700, Width: 520, Height: 24},
			mygo.Rectangle{X: 680, Width: 560, Height: 204}},
		{"prefer built in over primary", []mygo.Display{external, builtIn}, 1,
			mygo.Rectangle{X: -960, Y: 200, Width: 408, Height: 38},
			mygo.Rectangle{X: -1016, Y: 200, Width: 520, Height: 38},
			mygo.Rectangle{X: -1036, Y: 200, Width: 560, Height: 218}},
		{"missing work area", []mygo.Display{unavailable}, 2,
			mygo.Rectangle{X: 756, Width: 408, Height: 32},
			mygo.Rectangle{X: 700, Width: 520, Height: 32},
			mygo.Rectangle{X: 680, Width: 560, Height: 212}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			d, ok := notchDisplay(tc.displays)
			if !ok || d.ID != tc.id {
				t.Fatalf("display = %+v, %v; want ID %d", d, ok, tc.id)
			}
			for i, state := range []struct{ width, body int }{
				{islandCompact, 0}, {islandHover, 0}, {islandExpanded, 180},
			} {
				want := []mygo.Rectangle{tc.compact, tc.hover, tc.expanded}[i]
				if got := notchBounds(d, state.width, state.body); got != want {
					t.Errorf("bounds for width %d = %+v; want %+v", state.width, got, want)
				}
			}
		})
	}
	if got := notchBounds(builtIn, islandExpanded, 2000); got.Height != builtIn.Bounds.Height/2 {
		t.Fatalf("long island height = %d, want half the screen", got.Height)
	}
	if d, ok := notchDisplay(nil); ok {
		t.Fatalf("unexpected display with no screens: %+v", d)
	}
}

func TestNotchIslandSettingPersists(t *testing.T) {
	path := filepath.Join(t.TempDir(), "task-island")
	a := &App{}
	a.taskIsland.settingsFile = path
	if !readNotchIslandSetting(path) {
		t.Fatal("island is off by default")
	}
	a.setNotchIslandEnabled(false)
	if !a.taskIsland.disabled || readNotchIslandSetting(path) {
		t.Fatal("off was not persisted")
	}
	a.setNotchIslandEnabled(true)
	if a.taskIsland.disabled || !readNotchIslandSetting(path) {
		t.Fatal("on was not persisted")
	}
}
