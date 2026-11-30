package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"pal/apps/mac/internal/appstate"
)

// readDrafts is drafts.json once the writes on their way are done.
func readDrafts(t *testing.T, h *testApp) draftsSaved {
	t.Helper()
	h.a.drafts.flush()
	var saved draftsSaved
	data, err := os.ReadFile(h.a.drafts.path)
	if err != nil {
		t.Fatalf("草稿文件没写出来：%v", err)
	}
	if err := json.Unmarshal(data, &saved); err != nil {
		t.Fatalf("草稿文件读不了：%v", err)
	}
	return saved
}

// TestDraftsOutliveARestart: the words typed in the main chat and a task's
// box are back in the same boxes when the App starts again (老板 2026-10-30
// 「我希望在这里输入的消息，不应该因为重启了就消失」).
func TestDraftsOutliveARestart(t *testing.T) {
	path := filepath.Join(t.TempDir(), "heya", "drafts.json")
	h := newTestApp(t, queueTaskAPI(), true)
	h.a.drafts = &draftFile{path: path}
	// Words are written on a goroutine after each frame: write what is left here,
	// before the temporary directory goes, as quitting does.
	t.Cleanup(h.a.drafts.flush)
	h.waitReady(t)
	tt := h.chat(t)
	tt.Type("写到一半，还没想好")
	tt.Frame()
	tt = h.main(t)
	mustClick(t, tt, "整理本周提交")
	h.waitUntil(t, "读到任务详情", func(s appstate.Snapshot) bool { return s.Task != nil })
	tt.Frame()
	*h.a.taskDrafts[7] = "先别动线上的配置\n第二行"
	h.a.sessionDrafts["2222222222222222"] = new(string)
	*h.a.sessionDrafts["2222222222222222"] = "继续"
	h.a.cardDraft["q:plan-1:0"] = "换个目录"
	tt.Frame()
	saved := readDrafts(t, h)
	if saved.Chat != "写到一半，还没想好" || saved.Tasks["7"] != "先别动线上的配置\n第二行" ||
		saved.Sessions["2222222222222222"] != "继续" || saved.Cards["q:plan-1:0"] != "换个目录" {
		t.Fatalf("草稿没存全：%+v", saved)
	}
	if info, err := os.Stat(path); err != nil || info.Mode().Perm() != 0o600 {
		t.Errorf("草稿文件只该老板自己能读：%v %v", info.Mode(), err)
	}

	again := newTestApp(t, queueTaskAPI(), true)
	again.a.drafts = &draftFile{path: path}
	t.Cleanup(again.a.drafts.flush)
	again.a.loadDrafts()
	again.waitReady(t)
	if again.a.chatDraft != "写到一半，还没想好" || *again.a.taskDrafts[7] != "先别动线上的配置\n第二行" ||
		*again.a.sessionDrafts["2222222222222222"] != "继续" || again.a.cardDraft["q:plan-1:0"] != "换个目录" {
		t.Fatalf("重启后草稿没回来：%q %+v", again.a.chatDraft, again.a.savedDrafts())
	}
	// The boxes start from those words: what is typed next goes after them.
	tt = again.main(t)
	openFullRecord(t, again, tt)
	tt.Frame()
	tt.Type("，接着写")
	if again.a.chatDraft != "写到一半，还没想好，接着写" {
		t.Errorf("聊天框没接着上次的字：%q", again.a.chatDraft)
	}
	mustClick(t, tt, "整理本周提交")
	again.waitUntil(t, "读到任务详情", func(s appstate.Snapshot) bool { return s.Task != nil })
	tt.Frame()
	focusBox(t, tt)
	tt.Type("。")
	if got := *again.a.taskDrafts[7]; got != "先别动线上的配置\n第二行。" {
		t.Errorf("任务框没接着上次的字：%q", got)
	}
}

// TestSentDraftLeavesTheFile: words sent are no draft any more, and a box
// emptied by hand empties its place in the file.
func TestSentDraftLeavesTheFile(t *testing.T) {
	path := filepath.Join(t.TempDir(), "drafts.json")
	h := newTestApp(t, &testAPI{}, true)
	h.a.drafts = &draftFile{path: path}
	h.waitReady(t)
	h.a.newDraft = "新任务写一半"
	tt := h.chat(t)
	tt.Type("再说一遍")
	tt.Frame()
	if saved := readDrafts(t, h); saved.Chat != "再说一遍" || saved.New != "新任务写一半" {
		t.Fatalf("草稿没存：%+v", saved)
	}
	mustClick(t, tt, "发送")
	tt.Frame()
	h.a.newDraft = ""
	tt.Frame()
	if saved := readDrafts(t, h); saved.Chat != "" || saved.New != "" {
		t.Fatalf("发出去或清空的字还在文件里：%+v", saved)
	}
}

// TestBadDraftsFileStartsEmpty: a file that is not drafts leaves the boxes
// empty, and the next words write over it.
func TestBadDraftsFileStartsEmpty(t *testing.T) {
	path := filepath.Join(t.TempDir(), "drafts.json")
	if err := os.WriteFile(path, []byte("{not json"), 0o600); err != nil {
		t.Fatal(err)
	}
	h := newTestApp(t, &testAPI{}, true)
	h.a.drafts = &draftFile{path: path}
	h.a.loadDrafts()
	h.waitReady(t)
	if h.a.chatDraft != "" || len(h.a.taskDrafts) != 0 {
		t.Fatalf("坏文件读出了东西：%+v", h.a.savedDrafts())
	}
	tt := h.chat(t)
	tt.Type("新的")
	tt.Frame()
	if saved := readDrafts(t, h); saved.Chat != "新的" {
		t.Fatalf("坏文件没被新草稿覆盖：%+v", saved)
	}
}
