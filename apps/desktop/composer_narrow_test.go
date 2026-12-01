package main

import (
	"image/png"
	"os"
	"testing"

	"github.com/egoist/mygo/ui"
	"heya/apps/desktop/internal/appstate"
)

// TestNewTaskSendFitsNarrowWindow keeps Send inside the box when the chips
// of a narrow window do not fit on one line beside it (: a long folder,
// Seat and Dispatch pushed Send past the window's edge).
func TestNewTaskSendFitsNarrowWindow(t *testing.T) {
	h := newTestApp(t, seatsAPI(), true)
	h.waitReady(t)
	h.waitUntil(t, "座位状态", func(s appstate.Snapshot) bool { return s.SeatStatus != nil && len(s.Seats) > 0 })
	h.a.sel, h.a.newDir, h.a.newDraft = selNew, "/Users/alice/code/acme/react-h5-app", "看看这个新需求"
	const width = 860
	tt := ui.NewTester(h.a.mainView, width, 640)
	tt.Frame()
	if out := os.Getenv("SHOT"); out != "" {
		f, _ := os.Create(out)
		png.Encode(f, tt.Image())
		f.Close()
	}
	send, ok := tt.Find("发送")
	if !ok {
		t.Fatalf("没有 Send：%q", tt.Texts())
	}
	if send.X+send.W > width-40 {
		t.Errorf("Send 出了输入框：右边到 %.0f，窗口宽 %d", send.X+send.W, width)
	}
	// The options sit under the box, not beside Send.
	if dir, ok := tt.Find("/Users/alice/code/acme/react-h5-app"); !ok {
		t.Errorf("没有目录选项：%q", tt.Texts())
	} else if dir.Y < send.Y+send.H {
		t.Errorf("目录选项应在输入框下方：目录 y=%.0f，Send 底边 %.0f", dir.Y, send.Y+send.H)
	}
	for _, text := range tt.Texts() {
		chip, _ := tt.Find(text)
		if text != "发送" && chip.Y < send.Y+send.H && send.Y < chip.Y+chip.H && chip.X < send.X+send.W && send.X < chip.X+chip.W {
			t.Errorf("「%s」压在 Send 上", text)
		}
	}
}
