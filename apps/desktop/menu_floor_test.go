package main

import (
	"fmt"
	"os"
	"path/filepath"
	"testing"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
)

// TestTaskModelMenuStaysOffColumn: the task's model menu (600 wide, from a
// small chip in the box) opens inside the window and never over the left
// column, at every window width ( 细节普查).
func TestTaskModelMenuStaysOffColumn(t *testing.T) {
	str := func(s string) *string { return &s }
	seat, effort, model := "claude-opus", "medium", "claude-opus-5-5"
	task := heyaapi.Task{ID: 9, Title: "换个模型做", Status: "idle", CreatedAt: at(-30), Dir: "/tmp/report", Seat: &seat, Model: &model, Effort: &effort}
	api := &testAPI{tasks: []heyaapi.Task{task}, task: heyaapi.TaskDetail{Task: task}, seats: heyaapi.SeatsResponse{
		Seats:  []heyaapi.Seat{{Name: "claude-opus", Label: "Opus 5.5", Adapter: "claude", Model: str("claude-opus-5-5"), Effort: str("medium"), CanLead: true}},
		Models: heyaapi.SeatModels{Claude: []heyaapi.ModelOption{{ID: "claude-opus-5-5", Label: "Opus 5.5", Efforts: []string{"low", "medium"}}}},
	}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.a.state.RefreshSeats(h.a.context())
	h.waitUntil(t, "读到座位", func(s appstate.Snapshot) bool { return len(s.Seats) == 1 && len(s.SeatModels.Claude) > 0 })
	h.a.selectTask(9)
	h.a.state.OpenTask(h.a.context(), 9)
	h.waitUntil(t, "读到任务详情", func(s appstate.Snapshot) bool { return s.Task != nil })
	for _, w := range []int{900, 1000, 1120, 1280, 1600} {
		h.a.taskModelMenu = false
		width := float32(w)
		tt := ui.NewTester(h.a.mainView, w, 760)
		tt.Frame()
		tt.Frame()
		mustClick(t, tt, "Opus 5.5 · 中")
		if !h.a.taskModelMenu {
			t.Fatalf("%d: the chip did not open its menu", w)
		}
		for i := 0; i < 3; i++ {
			tt.Frame()
		}
		field, ok := tt.Find("找模型")
		if !ok {
			t.Fatalf("%.0f: menu not open: %q", width, tt.Texts())
		}
		// The panel: 5 padding and a 1 border around the picker, which pads 4.
		left := field.X - 10
		right := left + pickerWidth + 12
		roomy := width-h.a.navWidth() >= pickerWidth+24 // else the window wins over the column
		if right > width || roomy && left < h.a.navWidth() {
			t.Errorf("%.0f wide: menu from %.0f to %.0f, column ends at %.0f", width, left, right, h.a.navWidth())
		}
		if dir := os.Getenv("HEYA_SHOT"); dir != "" {
			saveShot(t, tt, filepath.Join(dir, fmt.Sprintf("task-model-menu-%.0f.png", width)))
		}
	}
}

// TestChipMenuFromNarrowAnchor: a 600-wide menu from a small chip just right
// of the column, in a window where it is moved (no room right of the chip)
// and its anchor's right end is left of 600, so mygo flips the panel first:
// it still opens inside the window and off the column.
func TestChipMenuFromNarrowAnchor(t *testing.T) {
	cases := []struct{ window, x float32 }{{1000, 60}, {1000, 100}, {1000, 160}, {1300, 500}, {1300, 800}}
	for _, k := range cases {
		open := true
		var panelAt ui.Rect
		tt := ui.NewTester(func(c *ui.Context) {
			ui.Row(c).Fill().Children(func() {
				kit.SetMenuFloor(320)
				ui.Box(c).Width(320).FillHeight()
				ui.Column(c).Grow(1).Padding(40, 0, 0, k.x).Children(func() {
					chip := ui.ButtonBase(c).Label("chip").Size(60, 24)
					kit.ChipMenu(c, chip, &open, func() {
						panelAt = ui.Box(c).Size(590, 100).LayoutBounds()
					})
				})
			})
		}, int(k.window), 400)
		for i := 0; i < 4; i++ {
			tt.Frame()
		}
		// The panel's frame: 5 padding and a 1 border around what it holds.
		frameX, frameW := panelAt.X-6, panelAt.W+12
		if panelAt.W == 0 || frameX < 320 || frameX+frameW > k.window {
			t.Errorf("window %.0f, chip at %.0f: menu at %v", k.window, 320+k.x, panelAt)
		}
		// Where it was moved, it lands 12 from the window's right edge.
		if chipX := 320 + k.x; chipX+frameW > k.window-12 {
			if want := k.window - 12 - frameW; frameX < want-1 || frameX > want+1 {
				t.Errorf("window %.0f, chip at %.0f: menu's left %.1f, want %.1f", k.window, chipX, frameX, want)
			}
		}
	}
}
