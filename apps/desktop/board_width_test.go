package main

import (
	"context"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/heyaapi"
)

// boardTestApp opens a parent task with children and the owner's board, so the
// subtree board shows, and returns a tester of the given content width.
func boardTestApp(t *testing.T, width int) (*testApp, *ui.Tester) {
	t.Helper()
	parent := int64(893)
	row := heyaapi.Task{ID: parent, Title: "跨机派单", Status: "idle", Dir: "heya", CreatedAt: at(-30), ReportedAt: at(-5), DisplayState: "done"}
	detail := row
	detail.Children = []heyaapi.TaskChild{
		{ID: 905, Title: "写测试", Column: "running", Reason: "running"},
		{ID: 909, Title: "上线验收", Column: "you", Reason: "card"},
	}
	api := &testAPI{tasks: []heyaapi.Task{row}, task: heyaapi.TaskDetail{Task: detail}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.a.selectTask(parent)
	h.a.state.OpenTask(context.Background(), parent)
	h.a.setTaskBoard(parent, true) // the board starts shut; the owner opens it
	tt := ui.NewTester(h.a.mainView, width, 900)
	deadline := time.Now().Add(3 * time.Second)
	for tt.Frame(); !hasLabel(tt, "上线验收") && time.Now().Before(deadline); tt.Frame() {
		time.Sleep(20 * time.Millisecond)
	}
	return h, tt
}

// The board's left edge drags its width within bounds, a double click
// restores the default, and the choice is kept for the next start.
func TestBoardWidthDragsKeepsAndRestores(t *testing.T) {
	const window = 1600
	h, tt := boardTestApp(t, window)
	if h.a.boardWidth() != boardWidthDefault {
		t.Fatalf("width %v, want %v", h.a.boardWidth(), boardWidthDefault)
	}
	fromEdge := func() float32 { return window - h.a.boardDrawWidth(window) }
	drag := func(to float32) {
		from := fromEdge()
		tt.Move(from, 300)
		tt.Press(from, 300)
		for i := 1; i <= 4; i++ {
			tt.Move(from+(to-from)*float32(i)/4, 300)
			tt.Frame()
		}
		tt.Release(to, 300)
		tt.Frame()
	}

	// Drag the left edge left: the board gets wider.
	drag(fromEdge() - 100)
	if h.a.boardW != 440 {
		t.Fatalf("width %v, want 440", h.a.boardW)
	}
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		saveShot(t, tt, dir+"/board-wide.png")
	}
	data, err := os.ReadFile(h.a.boardWidthFile)
	if err != nil || strings.TrimSpace(string(data)) != "440" {
		t.Fatalf("not kept: %q, %v", data, err)
	}
	h.a.boardW = 0
	h.a.loadBoardWidth()
	if h.a.boardW != 440 {
		t.Fatalf("next start uses %v", h.a.boardW)
	}

	// A long drag either way stops at the bounds.
	drag(fromEdge() - 600)
	if h.a.boardW != boardWidthMax {
		t.Fatalf("width %v past the most", h.a.boardW)
	}
	drag(fromEdge() + 600)
	if h.a.boardW != boardWidthMin {
		t.Fatalf("width %v past the least", h.a.boardW)
	}

	// A double click on the edge goes back to the default.
	edge := fromEdge()
	tt.ClickAt(edge, 300)
	tt.ClickAt(edge, 300)
	tt.Frame()
	tt.Frame()
	if h.a.boardW != boardWidthDefault {
		t.Fatalf("double click left %v", h.a.boardW)
	}

	// A kept width out of range falls back to the default.
	if err := os.WriteFile(h.a.boardWidthFile, []byte("9000\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	h.a.boardW = 0
	h.a.loadBoardWidth()
	if h.a.boardWidth() != boardWidthDefault {
		t.Fatal("a width out of range should fall back to the default")
	}
}

// A narrow window draws the board smaller so the conversation between the
// columns keeps sideMinContent; the width that was saved does not change.
func TestBoardWidthNarrowWindowKeepsMiddle(t *testing.T) {
	h := newTestApp(t, &testAPI{}, true)
	h.waitReady(t)
	if got := h.a.boardDrawWidth(1600); got != boardWidthDefault {
		t.Fatalf("wide window draws %v, want %v", got, boardWidthDefault)
	}
	h.a.boardW = boardWidthMax
	if got := h.a.boardDrawWidth(1600); got != boardWidthMax {
		t.Fatalf("wide window draws %v, want %v", got, boardWidthMax)
	}
	if got, want := h.a.boardDrawWidth(1400), float32(1400-320-sideMinContent); got != want {
		t.Fatalf("narrow window draws %v, want %v", got, want)
	}
	if got := h.a.boardDrawWidth(1000); got != boardWidthMin {
		t.Fatalf("very narrow window draws %v, want %v", got, boardWidthMin)
	}
	if h.a.boardW != boardWidthMax {
		t.Fatalf("a narrow window changed the saved width to %v", h.a.boardW)
	}

	// In the real layout the board stays to the right of the conversation,
	// leaving it sideMinContent of room between the left column and the board.
	h2, tt := boardTestApp(t, 1400)
	h2.a.boardW = boardWidthMax
	tt.Frame()
	board, okBoard := tt.Find("子任务 2")
	send, okSend := tt.Find("发送")
	if !okBoard || !okSend || board.X <= send.X {
		t.Fatalf("board not right of the conversation: board %v %v send %v %v", board, okBoard, send, okSend)
	}
	if room := board.X - h2.a.navWidth(); room < sideMinContent {
		t.Fatalf("conversation left only %v, want at least %v", room, sideMinContent)
	}
	if h2.a.boardW != boardWidthMax {
		t.Fatalf("narrow window changed the saved width to %v", h2.a.boardW)
	}
}
