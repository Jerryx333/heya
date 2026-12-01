package main

import (
	"context"
	"os"
	"testing"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/appstate"
)

// TestComposerBarOneLineInThreeColumns: with the board open in a 1100 window
// the box's bottom bar stays one line: the quick replies step aside, the
// chips (默认) keep beside the clip ( 细节普查).
func TestComposerBarOneLineInThreeColumns(t *testing.T) {
	h, tt := boardTestApp(t, 1100)
	for i := 0; i < 3; i++ {
		tt.Frame()
	}
	clip, ok1 := tt.Find("默认")
	send, ok2 := tt.Find("发送")
	if !ok1 || !ok2 {
		t.Fatalf("bar not drawn: %q", tt.Texts())
	}
	if d := clip.Y + clip.H/2 - (send.Y + send.H/2); d > 4 || d < -4 {
		t.Errorf("the chips went to another line: chip %v, Send %v", clip, send)
	}
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		saveShot(t, tt, dir+"/board-1100.png")
	}
	if tt.HasText("继续") {
		t.Error("the quick replies stayed beside chips that do not fit")
	}
	// Wider again: the quick replies come back.
	wide := ui.NewTester(h.a.mainView, 1600, 900)
	for i := 0; i < 3; i++ {
		wide.Frame()
	}
	if !wide.HasText("继续") {
		t.Errorf("the quick replies did not come back in a wide window: %q", wide.Texts())
	}
}

// TestComposerRepliesBackWhenChipsShrink: at one width, a long folder chip
// sends the quick replies away; once the folder is short again they come
// back without the window widening.
func TestComposerRepliesBackWhenChipsShrink(t *testing.T) {
	h, _ := boardTestApp(t, 1300)
	long := "/Users/alice/code/acme/a-very-long-project-folder-name/packages/web-app"
	h.api.mu.Lock()
	h.api.task.Task.Dir = long
	h.api.mu.Unlock()
	h.a.state.OpenTask(context.Background(), 893)
	h.waitUntil(t, "长目录", func(s appstate.Snapshot) bool { return s.Task != nil && s.Task.Task.Dir == long })
	tt := ui.NewTester(h.a.mainView, 1300, 900)
	for i := 0; i < 5; i++ {
		tt.Frame()
	}
	if tt.HasText("继续") {
		t.Fatal("the long folder should send the quick replies away at this width (the test's own setting)")
	}
	h.api.mu.Lock()
	h.api.task.Task.Dir = "heya"
	h.api.mu.Unlock()
	h.a.state.OpenTask(context.Background(), 893)
	h.waitUntil(t, "短目录", func(s appstate.Snapshot) bool { return s.Task != nil && s.Task.Task.Dir == "heya" })
	for i := 0; i < 5; i++ {
		tt.Frame()
	}
	if !tt.HasText("继续") {
		t.Errorf("the quick replies did not come back once the chips were short: %q", tt.Texts())
	}
}
