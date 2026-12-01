package main

import (
	"testing"

	"github.com/egoist/mygo/ui"
	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
)

// The lock is a row of New task's options card: a click on the row or
// on its switch turns it on once, not on and straight off again.
func TestNewTaskLockRowTurnsOnce(t *testing.T) {
	h := newTestApp(t, seatsAPI(), true)
	h.waitReady(t)
	h.waitUntil(t, "座位状态", func(s appstate.Snapshot) bool { return s.SeatStatus != nil && len(s.Seats) > 0 })
	h.a.sel, h.a.newSeat = selNew, "claude-opus"
	options := &heyaapi.TaskLockOptions{Makers: []heyaapi.TaskLockChoice{{Maker: "anthropic", Label: "Anthropic", Lead: []string{"claude-opus"}}}}
	h.a.lock = newTaskLock{options: options}
	tt := ui.NewTester(h.a.mainView, 1000, 760)
	tt.Frame()
	for i, target := range []string{"允许其他厂商", "仅限 Anthropic"} {
		h.a.lock.options = options
		if err := tt.Click(target); err != nil {
			t.Fatalf("点「%s」：%v %q", target, err, tt.Texts())
		}
		tt.Frame()
		if want := i == 0; h.a.lock.on != want {
			t.Fatalf("点行上的字后 lock.on=%v，要 %v", h.a.lock.on, want)
		}
	}
	// The switch itself, to the right of the note: off again now, one click turns it on.
	h.a.lock.options = options
	note, ok := tt.Find("允许其他厂商")
	if !ok {
		t.Fatalf("没有锁定说明：%q", tt.Texts())
	}
	tt.ClickAt(note.X+note.W+10+18, note.Y+note.H/2)
	tt.Frame()
	if !h.a.lock.on {
		t.Fatal("点开关后锁定没开：开关和整行各算了一次")
	}
}
