package main

import (
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
)

// newTaskOptionsTester opens New task with the seats page's seats; friend
// marks them as a friend's Mac's, ordered from its accounts.
func newTaskOptionsTester(t *testing.T, friend bool) (*testApp, *ui.Tester) {
	t.Helper()
	api := seatsAPI()
	if friend {
		api.seats.SeatPlan = heyaapi.SeatPlan{Recommended: &heyaapi.SeatRoles{Write: []string{"codex"}}}
	}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.waitUntil(t, "座位状态", func(s appstate.Snapshot) bool { return s.SeatStatus != nil && len(s.Seats) > 0 })
	h.a.sel, h.a.newSeat = selNew, "claude-opus"
	h.a.lock = newTaskLock{options: &heyaapi.TaskLockOptions{Makers: []heyaapi.TaskLockChoice{{Maker: "anthropic", Label: "Anthropic", Lead: []string{"claude-opus"}}}}}
	tt := ui.NewTester(h.a.mainView, 1120, 760)
	tt.Frame()
	return h, tt
}

// The owner's New task keeps Delegation and the lock, each saying on hover
// what it does; a friend's, whose seats come from its accounts, has neither
// (: 转活、锁定 are the owner's words for the owner's set-up).
func TestNewTaskDelegationAndLockExplainThemselves(t *testing.T) {
	shots := os.Getenv("HEYA_SHOT")
	h, tt := newTaskOptionsTester(t, false)
	if shots != "" {
		saveShot(t, tt, filepath.Join(shots, "mac-newtask-owner.png"))
	}
	mustLabel(t, tt, "委派 · 默认")
	for _, tip := range []struct{ target, tip string }{
		{"委派 · 默认", "主模型可以把写代码、检查、起草交给别的模型做；这里只管这一单"},
		{"只用一家厂商", "打开后这一单只交给当前模型那一家的模型，不发给别家（比如不想让内容到别家）"},
	} {
		r, ok := tt.Find(tip.target)
		if !ok {
			t.Fatalf("没有「%s」：%q", tip.target, tt.Texts())
		}
		tt.Move(r.X+r.W/2, r.Y+r.H/2)
		tt.Advance(time.Second)
		tt.Frame()
		if !tt.HasText(tip.tip) {
			t.Fatalf("悬停「%s」没有说明：%q", tip.target, tt.Texts())
		}
		if shots != "" && tip.target == "只用一家厂商" {
			saveShot(t, tt, filepath.Join(shots, "mac-newtask-owner-lock-tip.png"))
		} else if shots != "" {
			saveShot(t, tt, filepath.Join(shots, "mac-newtask-owner-dispatch-tip.png"))
		}
		tt.Move(1, 1)
		tt.Advance(time.Second)
		tt.Frame()
	}
	_ = h

	_, ft := newTaskOptionsTester(t, true)
	if shots != "" {
		saveShot(t, ft, filepath.Join(shots, "mac-newtask-friend.png"))
	}
	if !ft.HasText("模型") {
		t.Fatalf("朋友版没有模型行：%q", ft.Texts())
	}
	for _, gone := range []string{"委派", "只用一家厂商", "允许其他厂商"} {
		if ft.HasText(gone) {
			t.Fatalf("朋友版还有「%s」：%q", gone, ft.Texts())
		}
	}
}
