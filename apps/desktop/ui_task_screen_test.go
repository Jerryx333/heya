package main

import (
	"encoding/json"
	"testing"

	"heya/apps/desktop/internal/heyaapi"
)

//: the button stands under the notice only while it is the task's latest report.
func TestScreenNoticeLatestReport(t *testing.T) {
	var entries []heyaapi.TaskTimelineEntry
	if err := json.Unmarshal([]byte(`[{"kind":"owner","at":1,"text":"你好"},{"kind":"report","at":2,"text":"没登录","ref":"report:a","screen":"login"},{"kind":"owner","at":3,"text":"再试"}]`), &entries); err != nil {
		t.Fatal(err)
	}
	if entries[1].Screen != "login" {
		t.Fatalf("screen = %q", entries[1].Screen)
	}
	if !latestReport(entries, entries[1]) {
		t.Fatal("the notice is the latest report: its button shows")
	}
	entries = append(entries, heyaapi.TaskTimelineEntry{Kind: "report", At: 4, Ref: "report:b", Text: "做完了"})
	if latestReport(entries, entries[1]) {
		t.Fatal("a later report: the notice's button goes")
	}
}
