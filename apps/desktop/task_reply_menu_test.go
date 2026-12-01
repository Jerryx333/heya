package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
)

// TestReplyToAReportFromItsMenu: a report has no Reply button under it; its
// context menu's Reply answers all of it, and with words selected in it
// Reply to Selection answers only those (老板 「mac 回复块
// 支持右键回复…以及支持选中后回复」).
func TestReplyToAReportFromItsMenu(t *testing.T) {
	const words = "改好了，测试都过。要不要发布到线上？"
	task := heyaapi.Task{ID: 7, Title: "整理本周提交", Status: "idle", CreatedAt: at(-30)}
	api := &testAPI{tasks: []heyaapi.Task{task}, task: heyaapi.TaskDetail{Task: task,
		Timeline: []heyaapi.TaskTimelineEntry{{Kind: "report", Ref: "report:r1", At: at(-1), Text: words}}}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	tt := h.main(t)

	mustClick(t, tt, "整理本周提交")
	h.waitUntil(t, "读到回报", func(s appstate.Snapshot) bool { return s.Task != nil && len(s.Task.Timeline) == 1 })
	tt.Frame()
	if hasLabel(tt, "↩ Reply") {
		t.Fatal("the Reply button under the report is still there")
	}
	sent := func(n int) messageCall {
		h.waitUntil(t, "sent", func(appstate.Snapshot) bool {
			api.mu.Lock()
			defer api.mu.Unlock()
			return len(api.sendCalls) == n
		})
		api.mu.Lock()
		defer api.mu.Unlock()
		return api.sendCalls[n-1]
	}

	// Nothing selected: Reply answers the whole report.
	if err := tt.RightClick(words); err != nil {
		t.Fatal(err)
	}
	tt.Frame()
	// The menu is drawn in the window with the App's look.
	if tt.Menu() != nil || !hasLabel(tt, "回复") || hasLabel(tt, "回复所选文字") || !hasLabel(tt, "全部复制") || hasLabel(tt, "Select All") {
		t.Fatalf("menu %q", tt.Texts())
	}
	// Nothing selected, Copy All copies the whole report.
	tt.SetClipboard("")
	mustChoose(t, tt, "全部复制")
	if got := tt.Clipboard(); got != words {
		t.Fatalf("clipboard %q", got)
	}
	if err := tt.RightClick(words); err != nil {
		t.Fatal(err)
	}
	tt.Frame()
	mustClick(t, tt, "回复")
	tt.Advance(kit.MenuBlink)
	if r, ok := tt.Find("全部复制"); ok {
		tt.Move(r.X+r.W/2, r.Y+r.H/2)
	}
	tt.Frame()
	tt.Advance(kit.MenuFadeOut + 20*time.Millisecond)
	tt.Frame()
	mustLabel(t, tt, "↩ 回复回报 · "+clockText(at(-1))+"："+words)
	tt.Type("发布吧")
	tt.Frame()
	if *h.a.taskDrafts[7] != "发布吧" {
		t.Fatal("reply did not focus the task composer")
	}
	tt.Frame()
	mustClick(t, tt, "发送")
	if call := sent(1); call.Text != "发布吧" || call.Reply != "report:r1" || call.Quote != "" {
		t.Fatalf("sent %+v", call)
	}
	tt.Frame()

	// Some of it selected: Reply to Selection answers only that part.
	report, ok := tt.Find(words)
	if !ok {
		t.Fatal("no report")
	}
	y := report.Y + report.H/2
	tt.Press(report.X+1, y)
	tt.Move(report.X+80, y)
	tt.Release(report.X+80, y)
	tt.Frame()
	tt.RightClickAt(report.X+20, y)
	tt.Frame()
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		saveShot(t, tt, filepath.Join(dir, "reply-menu.png"))
	}
	if !hasLabel(tt, "复制") || hasLabel(tt, "全部复制") {
		t.Fatalf("menu with a selection %q", tt.Texts())
	}
	mustClick(t, tt, "回复所选文字")
	tt.Advance(kit.MenuBlink)
	if r, ok := tt.Find("全部复制"); ok {
		tt.Move(r.X+r.W/2, r.Y+r.H/2)
	}
	tt.Frame()
	tt.Advance(kit.MenuFadeOut + 20*time.Millisecond)
	tt.Frame()
	if !hasPrefixLabel(tt, "↩ 回复回报中的一段 · "+clockText(at(-1))+"：“改") {
		t.Fatalf("no line over the box for the part: %q", tt.Texts())
	}
	tt.Type("这句再说清楚")
	tt.Frame()
	if *h.a.taskDrafts[7] != "这句再说清楚" {
		t.Fatal("selection reply did not focus the task composer")
	}
	tt.Frame()
	mustClick(t, tt, "发送")
	call := sent(2)
	if call.Reply != "report:r1" || call.Quote == "" || call.Quote == words || !strings.HasPrefix(words, call.Quote) {
		t.Fatalf("sent %+v", call)
	}
}

func hasPrefixLabel(tt interface{ Texts() []string }, prefix string) bool {
	for _, text := range tt.Texts() {
		if strings.HasPrefix(text, prefix) {
			return true
		}
	}
	return false
}
