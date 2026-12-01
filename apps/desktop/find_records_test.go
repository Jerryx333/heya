package main

import (
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
)

// ⌘K searches the work records too (: 成果's 搜索 page moved there):
// off by default like the main chat, counted on its button; a record has
// nothing to open, so Return keeps the box and the side says so.
func TestFindWorkRecords(t *testing.T) {
	api := findTaskAPI()
	api.search = func(string) heyaapi.AppSearch { return heyaapi.AppSearch{} }
	api.review = testReview{local: true, info: heyaapi.ReviewInfo{Machines: []string{"mac-a"}, At: "04:30"},
		search: heyaapi.ReviewSearch{Total: 1, Hits: []heyaapi.ReviewHit{
			{Source: "mac-a", Date: "2026-10-29", Header: "Claude Code · ~/code/rereel · main · 09:00–09:10 · 2 轮", Line: 12, Snippet: "采集程序在外置盘"},
		}}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.waitUntil(t, "to-dos", func(s appstate.Snapshot) bool { return s.Review.Ready })
	tt := h.chat(t)
	tt.Key(ui.Cmd, ui.KeyK)
	tt.Type("采集程序")
	askHeya(h, tt)
	h.waitUntil(t, "records searched", func(s appstate.Snapshot) bool { return s.Review.Searched == "采集程序" })
	tt.Frame()
	if !reflect.DeepEqual(api.review.searches, []string{"采集程序:365"}) {
		t.Fatal(api.review.searches)
	}
	if !tt.HasText("只有工作记录命中（1 条）：点「工作记录」列出来。") || !tt.HasText("工作记录 · 1") {
		t.Fatalf("工作记录默认该藏起来并写数：%q", tt.Texts())
	}
	if tt.HasText("采集程序在外置盘") {
		t.Fatal("没打开工作记录就列出来了")
	}
	mustClick(t, tt, "工作记录 · 1")
	tt.Frame()
	mustLabel(t, tt, "工作记录 · ~/code/rereel")
	if !tt.HasText("这是 mac-a 上你问 Claude Code 或 Codex 的话，只能在这里看，没有对话可打开。") {
		t.Fatalf("预览没说明工作记录打不开：%q", tt.Texts())
	}
	if tt.HasText("去会话") || tt.HasText("跳到这条 ›") {
		t.Fatalf("工作记录不该有打开或跳转：%q", tt.Texts())
	}
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		saveShot(t, tt, filepath.Join(dir, "find-records.png"))
	}
	tt.Key(0, ui.KeyEnter)
	tt.Frame()
	if !h.a.findOpen {
		t.Fatal("回车把搜索框关了，工作记录没有地方可打开")
	}
	// Opened again, the work records are out again, like the main chat.
	tt.Key(0, ui.KeyEscape)
	tt.Frame()
	tt.Key(ui.Cmd, ui.KeyK)
	tt.Frame()
	if h.a.findRecords {
		t.Fatal("重新打开还开着工作记录")
	}
}

// A heya whose work records are not on this Mac has no 工作记录 button, and
// ⌘K does not ask for them.
func TestFindWorkRecordsOnlyOnHeyasMac(t *testing.T) {
	api := findTaskAPI()
	h := newTestApp(t, api, true)
	h.waitReady(t)
	// Settled first: hidden for the 403, not merely not read yet.
	h.waitUntil(t, "review hidden", func(s appstate.Snapshot) bool { return s.Review.Hidden })
	tt := h.chat(t)
	tt.Key(ui.Cmd, ui.KeyK)
	tt.Type("采集程序")
	askHeya(h, tt)
	tt.Frame()
	if tt.HasText("工作记录") {
		t.Fatalf("不在 heya 的 Mac 上不该有工作记录：%q", tt.Texts())
	}
	if len(api.review.searches) != 0 {
		t.Fatal(api.review.searches)
	}
}

// recordsAPI answers ⌘K's words with records of two days, the task's words
// and the main chat's as findTaskAPI has them.
func recordsAPI() *testAPI {
	api := findTaskAPI()
	api.search = func(string) heyaapi.AppSearch { return heyaapi.AppSearch{} }
	api.review = testReview{local: true, search: heyaapi.ReviewSearch{Total: 2, Hits: []heyaapi.ReviewHit{
		{Source: "mac-a", Date: "2026-10-26", Header: "Codex · ~/code/old · main", Line: 3, Snippet: "前天的 Theme 和日报"},
		{Source: "mac-b", Date: "2026-10-27", Header: "Claude Code · ~/code/new · main", Line: 9, Snippet: "今天的 Theme 和日报"},
	}}}
	return api
}

// findRecordsOn opens ⌘K on words, with the work records answered.
func findRecordsOn(t *testing.T, h *testApp, words string) *ui.Tester {
	t.Helper()
	h.waitUntil(t, "to-dos", func(s appstate.Snapshot) bool { return s.Review.Ready })
	tt := h.chat(t)
	tt.Key(ui.Cmd, ui.KeyK)
	tt.Type(words)
	askHeya(h, tt)
	h.waitUntil(t, "records searched", func(s appstate.Snapshot) bool { return !s.Review.Searching })
	tt.Frame()
	return tt
}

// Records sort by their day among the other words (they have no time):
// after the day's own task and chat words, the newer day first.
func TestFindWorkRecordsSortByDay(t *testing.T) {
	h := newTestApp(t, recordsAPI(), true)
	h.waitReady(t)
	tt := findRecordsOn(t, h, "Theme")
	h.a.findRecords, h.a.findMain = true, true
	tt.Frame()
	var order []string
	for _, hit := range h.a.findResults(h.a.state.Snapshot()) {
		order = append(order, kit.Fallback(hit.day, hit.key))
	}
	at := func(key string) int {
		for i, k := range order {
			if k == key {
				return i
			}
		}
		t.Fatalf("%s not listed: %q", key, order)
		return -1
	}
	if !(at("chat:21") < at("2026-10-27") && at("2026-10-27") < at("2026-10-26")) {
		t.Fatalf("order %q", order)
	}
}

// Main chat and records both hidden and nothing else: the note names both.
func TestFindOnlyMainChatAndRecords(t *testing.T) {
	h := newTestApp(t, recordsAPI(), true)
	h.waitReady(t)
	tt := findRecordsOn(t, h, "日报")
	if !tt.HasText("只有主会话（2 条）和工作记录（2 条）命中：点上面的开关列出来。") {
		t.Fatalf("两样都藏着该一起说：%q", tt.Texts())
	}
}

// A failed records search is said once 工作记录 is on, the other words
// listed or not, the closed filter on or not.
func TestFindWorkRecordsFailed(t *testing.T) {
	api := recordsAPI()
	api.review.searchErr = &heyaapi.Error{Status: 500, Code: "internal"}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	tt := findRecordsOn(t, h, "Theme")
	if tt.HasText("工作记录没搜成") {
		t.Fatal("开关关着就不该说")
	}
	h.a.findRecords = true
	tt.Frame()
	note := h.a.findNote(h.a.state.Snapshot(), len(h.a.findResults(h.a.state.Snapshot())))
	if !strings.HasPrefix(note, "工作记录没搜成：") {
		t.Fatalf("有别的命中也该说工作记录没搜成：%q", note)
	}
	h.a.findClosed, h.a.findOnlyClosed = true, true
	tt.Frame()
	if note := h.a.findNote(h.a.state.Snapshot(), len(h.a.findResults(h.a.state.Snapshot()))); !strings.HasPrefix(note, "工作记录没搜成：") {
		t.Fatalf("只看已关闭时也该说：%q", note)
	}
}

// 只看已关闭 and a folder list tasks: the records, like the main chat, are
// not among them (spec「Heya Mac 搜索」).
func TestFindWorkRecordsOutOfTaskFilters(t *testing.T) {
	h := newTestApp(t, recordsAPI(), true)
	h.waitReady(t)
	tt := findRecordsOn(t, h, "Theme")
	h.a.findRecords = true
	for _, only := range []bool{true, false} {
		h.a.findClosed, h.a.findOnlyClosed, h.a.findDir = only, only, ""
		if !only {
			h.a.findDir = "/Users/example/code/react-h5-app"
		}
		for _, hit := range h.a.findResults(h.a.state.Snapshot()) {
			if hit.day != "" {
				t.Fatalf("only closed %v / folder: record listed %+v", only, hit)
			}
		}
	}
	// Off, the button counts none there: it would list nothing (复核).
	h.a.findRecords = false
	for _, only := range []bool{true, false} {
		h.a.findClosed, h.a.findOnlyClosed, h.a.findDir = only, only, ""
		if !only {
			h.a.findDir = "/Users/example/code/react-h5-app"
		}
		tt.Frame()
		if h.a.findRecordsHidden != 0 || tt.HasText("工作记录 · 2") || slices.Contains(tt.Texts(), "工作记录") {
			t.Fatalf("only closed %v / folder: records counted %d", only, h.a.findRecordsHidden)
		}
	}
	h.a.findClosed, h.a.findOnlyClosed, h.a.findDir = false, false, ""
	tt.Frame()
	mustLabel(t, tt, "工作记录 · 2")
}

// Words asked before the to-dos were read (no records then) are asked of
// the records once they are, without typing again (复核); the tip is
// read then too when it was not yet.
func TestFindWorkRecordsAskedLate(t *testing.T) {
	api := recordsAPI()
	api.review.info = heyaapi.ReviewInfo{Machines: []string{"mac-a"}, At: "04:30"}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	tt := findRecordsOn(t, h, "Theme")
	if len(api.review.searches) != 1 {
		t.Fatal(api.review.searches)
	}
	// As if the words had been asked while the to-dos were not read yet.
	h.a.findRecordsAsked = ""
	tt.Frame()
	h.waitUntil(t, "asked again", func(appstate.Snapshot) bool {
		api.mu.Lock()
		defer api.mu.Unlock()
		return len(api.review.searches) == 2
	})
	tt.Frame()
	if len(api.review.searches) != 2 || api.review.searches[1] != "Theme:365" {
		t.Fatal(api.review.searches)
	}
	h.waitUntil(t, "tip read", func(s appstate.Snapshot) bool { return s.Review.Info.At == "04:30" })
}
