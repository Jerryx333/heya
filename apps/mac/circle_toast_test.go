package main

import (
	"os"
	"testing"
	"time"
)

// TestArrivalToast: someone come online shows at the window's top for
// the seconds heya said, then goes; the same name again is one banner, and a
// click puts it away early.
func TestArrivalToast(t *testing.T) {
	h := newTestApp(t, &testAPI{}, true)
	h.waitReady(t)
	tt := h.main(t)
	now := time.Date(2026, 11, 12, 10, 0, 0, 0, time.Local)
	h.a.now = func() time.Time { return now }
	h.a.circleOnline("el", "English", 5)
	h.a.circleOnline("小王", "English", 3)
	h.a.circleOnline("el", "English", 5)
	tt.Frame()
	if !tt.HasText("el 上线了") || !tt.HasText("小王 上线了") || len(h.a.arrivals) != 2 {
		t.Fatalf("没弹上线提示：%q %d", tt.Texts(), len(h.a.arrivals))
	}
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		saveShot(t, tt, dir+"/circle-online-toast.png")
	}
	now = now.Add(3 * time.Second)
	tt.Frame()
	if tt.HasText("小王 上线了") || !tt.HasText("el 上线了") {
		t.Fatalf("3 秒的该走了、5 秒的还在：%q", tt.Texts())
	}
	mustClick(t, tt, "el 上线了")
	tt.Frame()
	if tt.HasText("el 上线了") {
		t.Fatal("点了没收起")
	}
}
