package appstate

import (
	"context"
	"testing"

	"pal/apps/mac/internal/palapi"
)

// A task in Needs you rings once until it is opened or leaves it.
func TestNeedsYouRingsOnce(t *testing.T) {
	s := New(Deps{})
	you := palapi.Task{ID: 7, Status: "idle", Column: "you", ColumnReason: "decide", LatestReport: "r1"}
	s.setTasks([]palapi.Task{you})
	if !s.FirstChime(7) {
		t.Fatal("the first time in Needs you rings")
	}
	you.LatestReport, you.ColumnReason = "r2", "error"
	s.setTasks([]palapi.Task{you})
	if s.FirstChime(7) {
		t.Fatal("a second report while it still waits there does not ring")
	}
	if !s.FirstChime(8) {
		t.Fatal("another task rings on its own")
	}

	s.OpenTask(context.Background(), 7)
	if !s.FirstChime(7) {
		t.Fatal("opened, its next time rings again")
	}

	s.setTasks([]palapi.Task{{ID: 7, Status: "running", Column: "running", ColumnReason: "running"}})
	s.setTasks([]palapi.Task{you})
	if !s.FirstChime(7) {
		t.Fatal("left Needs you and came back: it rings again")
	}
	s.setTasks(nil)
	if s.FirstChime(7) {
		t.Fatal("missing from a list is not leaving Needs you")
	}

	// A pal from before the columns: an ask or an error is Needs you.
	old := palapi.Task{ID: 9, Status: "idle", DisplayState: "done", Decide: true, LatestReport: "a"}
	s.setTasks([]palapi.Task{old})
	s.FirstChime(9)
	old.LatestReport = "b"
	s.setTasks([]palapi.Task{old})
	if s.FirstChime(9) {
		t.Fatal("old pal: still asking, no second ring")
	}
	old.Decide = false
	s.setTasks([]palapi.Task{old})
	old.Decide, old.LatestReport = true, "c"
	s.setTasks([]palapi.Task{old})
	if !s.FirstChime(9) {
		t.Fatal("old pal: done in between, asking again rings")
	}
}
