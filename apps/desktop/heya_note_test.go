package main

import (
	"encoding/json"
	"fmt"
	"testing"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
)

// TestTimelineReadsHeyaNotes: a heya entry from  keeps its note and the
// owner's message behind it; one from an older daemon, or the start's words,
// has neither.
func TestTimelineReadsHeyaNotes(t *testing.T) {
	var detail heyaapi.TaskDetail
	body := `{"task":{"id":7},"timeline":[
		{"kind":"heya","at":1,"text":"开工"},
		{"kind":"heya","at":2,"text":"再看看 iOS","note":"relay","cause":{"eventId":41,"at":1700000000000}},
		{"kind":"heya","at":3,"text":"写代码 不用；评审 codex。","note":"allow"}
	]}`
	if err := json.Unmarshal([]byte(body), &detail); err != nil {
		t.Fatal(err)
	}
	first, relay, allow := detail.Timeline[0], detail.Timeline[1], detail.Timeline[2]
	if first.Note != "" || first.Cause != nil {
		t.Fatalf("the start's words: %+v", first)
	}
	if relay.Note != "relay" || relay.Cause == nil || relay.Cause.EventID != 41 || relay.Cause.At != 1700000000000 {
		t.Fatalf("relay: %+v %+v", relay, relay.Cause)
	}
	if allow.Note != "allow" || allow.Cause != nil {
		t.Fatalf("allow: %+v", allow)
	}
}

func TestHeyaNoteWords(t *testing.T) {
	relay := heyaapi.TaskTimelineEntry{Kind: "heya", Note: "relay", Text: "第一行\n第二行"}
	if got := heyaNoteText(relay); got != "Heya 补充：第一行\n第二行" {
		t.Fatalf("relay: %q", got)
	}
	allow := heyaapi.TaskTimelineEntry{Kind: "heya", Note: "allow", Text: "写代码 不用；评审 codex-sol、qoder；起草不用。"}
	if got := heyaNoteText(allow); got != "Heya 改了分工：写代码 不用；评审 codex-sol、qoder；起草不用。" {
		t.Fatalf("allow: %q", got)
	}
	if got := causeText(nil); got != "" {
		t.Fatalf("no cause: %q", got)
	}
	if got := causeText(&heyaapi.TimelineCause{EventID: 3, At: at(-5)}); got != "· 你在聊天 "+clockText(at(-5))+" 说的" {
		t.Fatalf("cause: %q", got)
	}
	if got := causeText(&heyaapi.TimelineCause{EventID: 3}); got != "· 你在聊天里说的" {
		t.Fatalf("cause without a time: %q", got)
	}
}

// TestHeyaNoteJumpsToTheOwnersWords: a task shows heya's additions as quiet
// lines, its start's words as before, and the line's cause opens the main
// chat at the owner's message, ringed.
func TestHeyaNoteJumpsToTheOwnersWords(t *testing.T) {
	const start, relay, allow = "把首页的按钮改成蓝色", "用户说顺便把设置页也改了", "写代码 不用；评审 codex-sol、qoder；起草不用。"
	task := heyaapi.Task{ID: 7, Title: "改按钮颜色", Status: "idle", CreatedAt: at(-30)}
	var events []heyaapi.Event
	for id := int64(40); id >= 1; id-- {
		events = append(events, heyaapi.Event{ID: id, Kind: "in", Via: "app", Text: fmt.Sprintf("聊天第 %d 句", id), CreatedAt: at(int(id) - 60)})
	}
	events[40-5] = heyaapi.Event{ID: 5, Kind: "in", Via: "app", Text: "设置页也一起改", CreatedAt: at(-55)}
	api := &testAPI{history: heyaapi.HistoryPage{Oldest: 1, Watermark: 40, Events: events}, tasks: []heyaapi.Task{task}}
	api.task = heyaapi.TaskDetail{Task: task, Timeline: []heyaapi.TaskTimelineEntry{
		{Kind: "heya", At: at(-30), Text: start},
		{Kind: "report", At: at(-20), Text: "首页改好了。"},
		{Kind: "heya", At: at(-10), Text: relay, Note: "relay", Cause: &heyaapi.TimelineCause{EventID: 5, At: at(-55)}},
		{Kind: "heya", At: at(-9), Text: allow, Note: "allow"},
	}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	tt := h.main(t)
	tt.Frame()
	mustClick(t, tt, "改按钮颜色")
	h.waitUntil(t, "task", func(s appstate.Snapshot) bool { return s.Task != nil })
	tt.Frame()
	for _, text := range []string{start, "Heya 补充：" + relay, "Heya 改了分工：" + allow} {
		if !tt.HasText(text) {
			t.Fatalf("no %q: %q", text, tt.Texts())
		}
	}
	for _, text := range tt.Texts() {
		if text == relay || text == allow {
			t.Fatalf("a note shown as a message: %q", text)
		}
	}
	mustClick(t, tt, "· 你在聊天 "+clockText(at(-55))+" 说的")
	if h.a.sel != selChat || h.a.focusEventID != 5 {
		t.Fatalf("sel %q, focus %d", h.a.sel, h.a.focusEventID)
	}
	h.waitUntil(t, "history", func(s appstate.Snapshot) bool { return s.HistoryLoaded && len(s.Events) > 0 })
	for range 3 {
		tt.Frame()
	}
	if h.a.scrollCard != 0 {
		t.Fatalf("still to scroll to %d", h.a.scrollCard)
	}
	if !tt.HasText("设置页也一起改") {
		t.Fatalf("the owner's words are not in view: %q", tt.Texts())
	}
	// 40 is also the left column's preview.
	if tt.HasText("聊天第 39 句") {
		t.Fatalf("the chat stayed at its end: %q", tt.Texts())
	}
}

func TestHeyaAutoContinueNote(t *testing.T) {
	for _, text := range []string{"网络断了一下，已自动接着做", "The connection dropped briefly. Automatically continuing."} {
		entry := heyaapi.TaskTimelineEntry{Kind: "heya", Note: "auto-continue", Text: text}
		if got := heyaNoteText(entry); got != text {
			t.Fatalf("auto continuation should stay a single quiet line: %q", got)
		}
	}
}

func TestHeyaAutoContinueCancelledNote(t *testing.T) {
	for _, text := range []string{"已取消自动接着做。", "Automatic continuation cancelled."} {
		t.Run(text, func(t *testing.T) {
			entry := heyaapi.TaskTimelineEntry{Kind: "heya", Note: "auto-continue-cancelled", Text: text}
			if got := heyaNoteText(entry); got != text {
				t.Fatalf("cancelled continuation should stay a single quiet line: got %q, want %q", got, text)
			}
		})
	}
}
