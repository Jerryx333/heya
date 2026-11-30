package main

import (
	"testing"

	"github.com/egoist/mygo/ui"
)

// What a task left running folds to its count on a click and opens on
// another, per task.
func TestTaskBackgroundFolds(t *testing.T) {
	h := newTestApp(t, keyboardTaskAPI(), true)
	h.waitReady(t)
	lines := []backgroundLine{{"命令", "aiw xhz 派单", "1 小时 27 分"}, {"命令", "aiw sample-assistant 派单", "44 分"}}
	tt := ui.NewTester(func(c *ui.Context) { h.a.taskBackgroundView(c, 7, "● 后台在跑 2 个", lines) }, 600, 200)
	tt.Frame()
	if !tt.HasText("aiw xhz 派单") || !tt.HasText("● 后台在跑 2 个") {
		t.Fatalf("opened: %q", tt.Texts())
	}
	mustClick(t, tt, "收起后台活动")
	tt.Frame()
	if tt.HasText("aiw xhz 派单") || tt.HasText("44 分") || !tt.HasText("● 后台在跑 2 个") || !h.a.backgroundFolded[7] {
		t.Fatalf("folded: %q", tt.Texts())
	}
	if h.a.backgroundFolded[8] {
		t.Fatal("another task folded too")
	}
	mustClick(t, tt, "展开后台活动")
	tt.Frame()
	if !tt.HasText("aiw sample-assistant 派单") {
		t.Fatalf("opened again: %q", tt.Texts())
	}
}
