package main

import (
	"os"
	"path/filepath"
	"testing"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
)

// TestNavCardsShots is the column in 老板 's picture: only 稍后 with its
// one row chosen, 在等别的 and 已关闭 folded. Every group still reads as a
// card: the folded headings are cards, the chosen row a ground inside one.
func TestNavCardsShots(t *testing.T) {
	dir := os.Getenv("HEYA_SHOT")
	if dir == "" {
		t.Skip("HEYA_SHOT not set")
	}
	api := &testAPI{tasks: []heyaapi.Task{
		{ID: 1200, Title: "解释这段关于模型逆向与渗透的说法", Status: "idle", DisplayState: "done", CreatedAt: at(-60), Later: true},
		{ID: 1201, Title: "等对方回邮件", Status: "idle", Incomplete: true, CreatedAt: at(-90)},
		{ID: 1100, Title: "整理上周的报销", Status: "closed", CreatedAt: at(-600)},
		{ID: 1101, Title: "看下备份脚本", Status: "closed", CreatedAt: at(-900)},
	}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.waitUntil(t, "读到任务", func(s appstate.Snapshot) bool { return len(s.Tasks) == 4 })
	h.a.setFolded(foldWaiting, true)
	h.a.setFolded(foldClosed, true)
	h.a.selectTask(1200)
	for _, dark := range []bool{false, true} {
		tt := h.main(t)
		tt.SetDark(dark)
		tt.Frame()
		tt.Frame()
		mustLabel(t, tt, "解释这段关于模型逆向与渗透的说法")
		name := "nav-cards-light.png"
		if dark {
			name = "nav-cards-dark.png"
		}
		saveShot(t, tt, filepath.Join(dir, name))
	}
}
