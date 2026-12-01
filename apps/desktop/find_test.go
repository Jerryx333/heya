package main

import (
	"context"
	"fmt"
	"os"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
)

func findTaskAPI() *testAPI {
	task := heyaapi.Task{ID: 12, Title: "改登录页", Status: "idle", CreatedAt: at(-90)}
	return &testAPI{
		tasks: []heyaapi.Task{task, {ID: 13, Title: "整理周报", Status: "idle", CreatedAt: at(-80), Dir: "/Users/example/code/react-h5-app"}},
		task: heyaapi.TaskDetail{Task: task, Timeline: []heyaapi.TaskTimelineEntry{
			{Kind: "owner", At: at(-90), Text: "登录页的按钮颜色改成主题色"},
			{Kind: "report", At: at(-60), Text: "改好了，按钮现在跟着 Theme 走。"},
			{Kind: "owner", At: at(-30), Text: "再看看暗色"},
			{Kind: "report", At: at(-10), Text: "暗色下按钮也对了。"},
		}},
		history: heyaapi.HistoryPage{Oldest: 20, Watermark: 21, Events: []heyaapi.Event{
			{ID: 21, Kind: "out", Type: "reply", Text: "日报发好了，附上 Theme 的说明。", CreatedAt: at(-2)},
			{ID: 20, Kind: "in", Outlet: "app", Via: "app", Text: "发一下日报", CreatedAt: at(-3)},
		}},
	}
}

func TestFindSnippetAndTerms(t *testing.T) {
	terms := findTerms("  Theme  按钮 ")
	if strings.Join(terms, "|") != "theme|按钮" {
		t.Fatalf("词：%q", terms)
	}
	if !findMatches("按钮跟着 THEME 走", terms) || findMatches("只有按钮", terms) {
		t.Error("要每个词都命中、不分大小写")
	}
	long := strings.Repeat("前文", 40) + "关键词" + strings.Repeat("后文", 100)
	snippet := findSnippet(long, []string{"关键词"})
	if !strings.HasPrefix(snippet, "…") || !strings.HasSuffix(snippet, "…") || !strings.Contains(snippet, "关键词") {
		t.Errorf("摘要没围着命中处：%q", snippet)
	}
	spans := findSpans("按钮跟着 Theme 走", []string{"theme"}, kit.Colors(false))
	if len(spans) != 3 || spans[1].Text != "Theme" || spans[1].Weight != 600 {
		t.Errorf("高亮：%+v", spans)
	}
}

// TestFindInTaskJumpsToTheEntry: ⌘F in a task searches its timeline, newest
// first; Down and Return open the older match, which the timeline rings, and
// the task stays shown.
func TestFindInTaskJumpsToTheEntry(t *testing.T) {
	h := newTestApp(t, findTaskAPI(), true)
	h.waitReady(t)
	tt := h.main(t)
	mustClick(t, tt, "改登录页")
	for i := 0; i < 5 && h.a.state.Snapshot().Task == nil; i++ {
		tt.Frame()
	}
	tt.Key(ui.Cmd, ui.KeyF)
	if !h.a.findOpen || h.a.findScope != findHere || !typing(tt) {
		t.Fatalf("⌘F 没在当前会话打开搜索：开 %v 范围 %q 打字 %v", h.a.findOpen, h.a.findScope, typing(tt))
	}
	tt.Type("按钮")
	tt.Frame()
	hits := h.a.findResults(h.a.state.Snapshot())
	if len(hits) != 3 || !strings.Contains(hits[0].snippet, "暗色下") {
		t.Fatalf("任务里的命中（新的在前）：%+v", hits)
	}
	if !tt.HasText("按钮") || !tt.HasText("本会话") {
		t.Fatalf("结果没画出来：%q", tt.Texts())
	}
	tt.Key(0, ui.KeyDown)
	if h.a.sel != taskSel(12) || h.a.findPick != 1 {
		t.Fatalf("↓ 该选第二条、不动左栏：选中 %q 第 %d 条", h.a.sel, h.a.findPick)
	}
	tt.Key(0, ui.KeyEnter)
	tt.Frame()
	if h.a.findOpen {
		t.Fatal("回车后搜索框该关掉")
	}
	if spot := h.a.findSpot; spot.sel != taskSel(12) || spot.at != at(-60) || spot.kind != "report" || !spot.scrolled {
		t.Fatalf("没跳到那条回报：%+v", spot)
	}
	if h.a.sel != taskSel(12) {
		t.Fatalf("跳完不该离开任务：%q", h.a.sel)
	}
}

// TestFindEscapeKeepsTheConversation: Escape shuts the box only.
func TestFindEscapeKeepsTheConversation(t *testing.T) {
	h := newTestApp(t, findTaskAPI(), true)
	h.waitReady(t)
	tt := h.chat(t)
	tt.Key(ui.Cmd, ui.KeyK)
	if !h.a.findOpen || h.a.findScope != findAll {
		t.Fatalf("在主聊天按 ⌘K 该搜全部：%v %q", h.a.findOpen, h.a.findScope)
	}
	tt.Key(ui.Cmd, ui.KeyF)
	if h.a.findScope != findHere {
		t.Fatalf("框开着按 ⌘F 该换成当前会话：%q", h.a.findScope)
	}
	tt.Key(0, ui.KeyEscape)
	tt.Frame()
	if h.a.findOpen || h.a.sel != selChat {
		t.Fatalf("Esc 该只关搜索：开 %v 选中 %q", h.a.findOpen, h.a.sel)
	}
}

// TestFindInChatRingsHeyasReply: a hit in heya's words opens the chat at it.
func TestFindInChatRingsHeyasReply(t *testing.T) {
	h := newTestApp(t, findTaskAPI(), true)
	h.waitReady(t)
	tt := h.chat(t)
	tt.Key(ui.Cmd, ui.KeyF)
	tt.Type("日报 theme")
	tt.Frame()
	hits := h.a.findResults(h.a.state.Snapshot())
	if len(hits) != 1 || hits[0].who != "Heya" {
		t.Fatalf("主聊天的命中：%+v", hits)
	}
	tt.Key(0, ui.KeyEnter)
	tt.Frame()
	if h.a.focusEventID != 21 || h.a.sel != selChat {
		t.Fatalf("没跳到 heya 那条回复：%d %q", h.a.focusEventID, h.a.sel)
	}
}

// TestFindAllOpensATask: from the new task form ⌘K searches All; a task's
// title found opens it, and This conversation cannot be chosen there.
func TestFindAllOpensATask(t *testing.T) {
	h := newTestApp(t, findTaskAPI(), true)
	h.waitReady(t)
	tt := h.main(t)
	tt.Key(ui.Cmd, ui.KeyK)
	if !h.a.findOpen || h.a.findScope != findAll {
		t.Fatalf("新任务页按 ⌘K 该搜全部：%v %q", h.a.findOpen, h.a.findScope)
	}
	tt.Type("周报")
	tt.Frame()
	if !tt.HasText("#13") {
		t.Fatalf("全部里没有任务标题：%q", tt.Texts())
	}
	tt.Key(0, ui.KeyEnter)
	tt.Frame()
	if h.a.sel != taskSel(13) || h.a.findOpen {
		t.Fatalf("回车没打开任务：%q 开 %v", h.a.sel, h.a.findOpen)
	}
}

// TestFindFromTheBox: ⌘K works while the composer has the caret.
func TestFindFromTheBox(t *testing.T) {
	h := newTestApp(t, findTaskAPI(), true)
	h.waitReady(t)
	tt := h.main(t)
	if !typing(tt) {
		t.Fatal("新任务的框该有光标")
	}
	tt.Type("草稿")
	tt.Key(ui.Cmd, ui.KeyK)
	tt.Frame()
	if !h.a.findOpen || h.a.newDraft != "草稿" {
		t.Fatalf("输入框里按 ⌘K：开 %v 草稿 %q", h.a.findOpen, h.a.newDraft)
	}
	tt.Type("改")
	tt.Frame()
	if h.a.findText != "改" {
		t.Fatalf("字没进搜索框：%q / %q", h.a.findText, h.a.newDraft)
	}
}

// TestFindInSessionRingsTheBlock: a hit inside folded commands rings their
// block; the thinking stays out of the search.
func TestFindInSessionRingsTheBlock(t *testing.T) {
	messages := append(sampleConversation(), heyaapi.SessionMessage{Seq: 11, At: at(0), Role: "thinking", Text: "update-local 想一想"})
	api := &testAPI{sessions: heyaapi.SessionsResponse{Sessions: ownerSessions()},
		messages: map[string]heyaapi.SessionMessages{"2222222222222222": {Messages: messages}}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.a.state.RefreshSessions(context.Background())
	tt := h.main(t)
	tt.Frame()
	mustClick(t, tt, "热更新方案")
	h.waitUntil(t, "conversation read", func(s appstate.Snapshot) bool { return len(s.Terminal.Messages) > 0 })
	tt.Key(ui.Cmd, ui.KeyF)
	tt.Type("update-local")
	tt.Frame()
	hits := h.a.findResults(h.a.state.Snapshot())
	if len(hits) != 2 || hits[0].who != "Claude" || hits[1].who != "命令" {
		t.Fatalf("会话里的命中：%+v", hits)
	}
	if os.Getenv("HEYA_SHOT") != "" {
		saveShot(t, tt, os.Getenv("HEYA_SHOT")+"-find.png")
	}
	tt.Key(0, ui.KeyDown)
	tt.Key(0, ui.KeyEnter)
	tt.Frame()
	if spot := h.a.findSpot; spot.seq != 8 || !spot.scrolled {
		t.Fatalf("没跳到那条命令：%+v", spot)
	}
	if !h.a.commandsOpen[fmt.Sprintf("%d:%d", at(-1), 8)] {
		t.Error("命中在折起的命令里，该自动展开")
	}
	if os.Getenv("HEYA_SHOT") != "" {
		saveShot(t, tt, os.Getenv("HEYA_SHOT")+"-ring.png")
	}
}

// TestFindHereFallsBackToAll: ⌘F in a task finding nothing there shows
// another task's title from All.
func TestFindHereFallsBackToAll(t *testing.T) {
	h := newTestApp(t, findTaskAPI(), true)
	h.waitReady(t)
	tt := h.main(t)
	mustClick(t, tt, "改登录页")
	for i := 0; i < 5 && h.a.state.Snapshot().Task == nil; i++ {
		tt.Frame()
	}
	tt.Key(ui.Cmd, ui.KeyF)
	tt.Type("周报")
	tt.Frame()
	if !tt.HasText("本会话没有命中，下面是全部里的：") || !tt.HasText("#13") {
		t.Fatalf("当前会话没有时该给全部的结果：%q", tt.Texts())
	}
	// All searches the open task's words too.
	tt.Key(ui.Cmd, ui.KeyK)
	h.a.findText = "暗色下"
	tt.Frame()
	hits := h.a.findResults(h.a.state.Snapshot())
	if len(hits) != 1 || hits[0].task != 12 {
		t.Fatalf("全部里该有当前任务的内容：%+v", hits)
	}
}

// TestFindATaskByFolder: All finds a task by its folder, and says which.
func TestFindATaskByFolder(t *testing.T) {
	h := newTestApp(t, findTaskAPI(), true)
	h.waitReady(t)
	tt := h.main(t)
	tt.Key(ui.Cmd, ui.KeyK)
	tt.Type("h5-app")
	tt.Frame()
	if !tt.HasText("目录 react-h5-app") {
		t.Fatalf("按目录没搜到任务：%q", tt.Texts())
	}
	tt.Key(0, ui.KeyEnter)
	tt.Frame()
	if h.a.sel != taskSel(13) {
		t.Fatalf("回车没打开任务：%q", h.a.sel)
	}
}

// askHeya lets the box ask heya at once, as when the typing has stopped.
func askHeya(h *testApp, tt *ui.Tester) {
	h.a.findTypedAt = time.Time{}
	tt.Frame()
	tt.Frame()
}

// TestFindAllAsksHeyaForOtherTasks: words only in a task not open come from
// heya; Return opens that task from the entry on and rings it.
func TestFindAllAsksHeyaForOtherTasks(t *testing.T) {
	api := findTaskAPI()
	api.search = func(query string) heyaapi.AppSearch {
		return heyaapi.AppSearch{Total: 2, Hits: []heyaapi.SearchHit{
			{Kind: "task", Task: 13, Title: "整理周报", At: at(-500), Who: "report", Text: "周报里写了 Bark 的事"},
			{Kind: "chat", ID: 21, At: at(-2), Who: "heya", Text: "日报发好了，附上 Theme 的说明。"},
		}}
	}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	tt := h.chat(t)
	tt.Key(ui.Cmd, ui.KeyK)
	tt.Type("bark")
	askHeya(h, tt)
	if got := api.searchAsked; len(got) != 1 || got[0] != "bark" {
		t.Fatalf("没问 heya：%q", got)
	}
	if !tt.HasText("#13 整理周报") || !tt.HasText("回报: 周报里写了 Bark 的事") {
		t.Fatalf("别的任务里的话没列出来：%q", tt.Texts())
	}
	tt.Key(0, ui.KeyDown) // the chat's reply is newer
	tt.Key(0, ui.KeyEnter)
	tt.Frame()
	if h.a.sel != taskSel(13) || h.a.findSpot.at != at(-500) || h.a.findSpot.kind != "report" {
		t.Fatalf("没打开那个任务的那条：%q %+v", h.a.sel, h.a.findSpot)
	}
	if froms := api.taskFroms; len(froms) == 0 || froms[len(froms)-1] != at(-500) {
		t.Fatalf("没从那条起读任务：%v", froms)
	}
}

// TestFindMergesHeyaWithWhatIsLoaded: the same words from the App and heya
// show once; an older heya without the route leaves the App's own.
func TestFindMergesHeyaWithWhatIsLoaded(t *testing.T) {
	api := findTaskAPI()
	api.search = func(string) heyaapi.AppSearch {
		return heyaapi.AppSearch{Total: 1, Hits: []heyaapi.SearchHit{{Kind: "chat", ID: 21, At: at(-2), Who: "heya", Text: "日报发好了，附上 Theme 的说明。"}}}
	}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	tt := h.chat(t)
	tt.Key(ui.Cmd, ui.KeyF)
	tt.Type("日报")
	askHeya(h, tt)
	if hits := h.a.findResults(h.a.state.Snapshot()); len(hits) != 2 {
		t.Fatalf("老板的一条加 heya 的一条，不该重复：%+v", hits)
	}
	api.mu.Lock()
	api.search = nil
	api.mu.Unlock()
	tt.Key(0, ui.KeyEscape)
	tt.Key(ui.Cmd, ui.KeyF)
	tt.Frame()
	askHeya(h, tt)
	if hits := h.a.findResults(h.a.state.Snapshot()); len(hits) != 2 {
		t.Fatalf("旧 heya 没有接口时照样搜已加载的：%+v", hits)
	}
}

// TestFindOpensAnOlderChatMessage: a message heya found before the pages
// loaded opens once they are read.
func TestFindOpensAnOlderChatMessage(t *testing.T) {
	api := findTaskAPI()
	api.history.Oldest = 3
	api.historyOlder = heyaapi.HistoryPage{Oldest: 3, Watermark: 21, Events: []heyaapi.Event{
		{ID: 4, Kind: "out", Type: "reply", Text: "很早以前的 Bark 说明", CreatedAt: at(-3000)},
		{ID: 3, Kind: "in", Outlet: "app", Via: "app", Text: "早", CreatedAt: at(-3001)},
	}}
	api.search = func(string) heyaapi.AppSearch {
		return heyaapi.AppSearch{Total: 1, Hits: []heyaapi.SearchHit{{Kind: "chat", ID: 4, At: at(-3000), Who: "heya", Text: "很早以前的 Bark 说明"}}}
	}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	tt := h.chat(t)
	tt.Key(ui.Cmd, ui.KeyK)
	tt.Type("bark")
	askHeya(h, tt)
	if tt.HasText("Older main chat messages are not loaded yet") {
		t.Fatal("heya 搜过全部，就不该再提示没加载")
	}
	// The main chat stays out of All until 主会话 is on.
	if !tt.HasText("只有主会话命中（1 条）：点「主会话」列出来。") || !tt.HasText("主会话 · 1") {
		t.Fatalf("主会话默认该藏起来并写数：%q", tt.Texts())
	}
	mustClick(t, tt, "主会话 · 1")
	tt.Frame()
	if !h.a.findMain || !tt.HasText("主会话") {
		t.Fatal("点主会话没列出来")
	}
	tt.Key(0, ui.KeyEnter)
	tt.Frame()
	if h.a.focusEventID != 4 || h.a.sel != selChat {
		t.Fatalf("没翻到那条老消息：%d %q", h.a.focusEventID, h.a.sel)
	}
	found := false
	for _, event := range h.a.state.Snapshot().Events {
		found = found || event.ID == 4
	}
	if !found {
		t.Fatal("老的一页没读进来")
	}
}

// TestFindLeavesClosedTasksOut: All lists the open tasks; closed ones, by
// title or by heya's words in them, wait behind Closed tasks, then come after.
func TestFindLeavesClosedTasksOut(t *testing.T) {
	api := findTaskAPI()
	api.tasks = append(api.tasks,
		heyaapi.Task{ID: 14, Title: "周报模板", Status: "closed", CreatedAt: at(-5), Dir: "/Users/example/code/react-h5-app"},
		heyaapi.Task{ID: 15, Title: "旧需求", Status: "closed", CreatedAt: at(-4)})
	api.search = func(query string) heyaapi.AppSearch {
		return heyaapi.AppSearch{Total: 1, Hits: []heyaapi.SearchHit{
			{Kind: "task", Task: 15, Title: "旧需求", At: at(-1), Who: "report", Text: "周报的旧写法"},
		}}
	}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	tt := h.chat(t)
	tt.Key(ui.Cmd, ui.KeyK)
	tt.Type("周报")
	askHeya(h, tt)
	if !tt.HasText("#13") || tt.HasText("周报模板") || tt.HasText("旧需求") {
		t.Fatalf("关着的任务默认不该列出来：%q", tt.Texts())
	}
	if !tt.HasText("含已关闭 · 2") {
		t.Fatalf("没提示有几条关着的：%q", tt.Texts())
	}
	if err := tt.Click("含已关闭 · 2"); err != nil {
		t.Fatal(err)
	}
	tt.Frame()
	if !h.a.findClosed || !tt.HasText("周报模板") || !tt.HasText("旧需求") {
		t.Fatalf("打开开关后该列出关着的：%q", tt.Texts())
	}
	// The open task comes first though the closed ones are newer.
	if hits := h.a.findResults(h.a.state.Snapshot()); len(hits) < 3 || hits[0].closed || !hits[len(hits)-1].closed {
		t.Fatalf("开着的该排前面：%+v", hits)
	}
	tt.Key(0, ui.KeyEscape)
	tt.Key(ui.Cmd, ui.KeyK)
	tt.Frame()
	if h.a.findClosed {
		t.Fatal("重新打开搜索该回到默认不列关着的")
	}
}

// TestFindFolderChips: the folders row is there before typing; a click lists
// that folder's open tasks, a word narrows them, a second click lets go.
func TestFindFolderChips(t *testing.T) {
	api := findTaskAPI()
	api.tasks = append(api.tasks,
		heyaapi.Task{ID: 14, Title: "活动页跳转", Status: "idle", CreatedAt: at(-5), Dir: "/Users/example/code/react-h5-app"},
		heyaapi.Task{ID: 15, Title: "旧需求", Status: "closed", CreatedAt: at(-4), Dir: "/Users/example/code/react-h5-app"},
		heyaapi.Task{ID: 16, Title: "heya 修 bug", Status: "idle", CreatedAt: at(-3), Dir: "/Users/example/code/ai/heya"})
	h := newTestApp(t, api, true)
	h.waitReady(t)
	tt := h.chat(t)
	tt.Key(ui.Cmd, ui.KeyK)
	tt.Frame()
	if !tt.HasText("react-h5-app · 2") || !tt.HasText("heya · 1") {
		t.Fatalf("没打字也该列出开着的目录：%q", tt.Texts())
	}
	if err := tt.Click("react-h5-app · 2"); err != nil {
		t.Fatal(err)
	}
	tt.Frame()
	if !tt.HasText("任务: 整理周报") || !tt.HasText("任务: 活动页跳转") || tt.HasText("任务: 旧需求") || tt.HasText("任务: heya 修 bug") {
		t.Fatalf("点目录该列它下面开着的任务：%q", tt.Texts())
	}
	tt.Type("跳转")
	tt.Frame()
	if !tt.HasText("任务: 活动页跳转") || tt.HasText("任务: 整理周报") {
		t.Fatalf("目录里再按字筛：%q", tt.Texts())
	}
	tt.Key(0, ui.KeyEnter)
	tt.Frame()
	if h.a.sel != taskSel(14) {
		t.Fatalf("回车没打开任务：%q", h.a.sel)
	}
	tt.Key(ui.Cmd, ui.KeyK)
	tt.Frame()
	if h.a.findDir != "" {
		t.Fatal("重新打开搜索该不选目录")
	}
}

// TestFindOneRowPerTask: All lists each task once, its first hit with how
// many more; the chat's stay one by one.
func TestFindOneRowPerTask(t *testing.T) {
	hits := onePerTask([]findHit{
		{key: "task:418:3:report", task: 418, place: "菜单", at: 3},
		{key: "task:418:2:report", task: 418, place: "菜单", at: 2},
		{key: "chat:5", place: "完整记录", at: 2},
		{key: "chat:4", place: "完整记录", at: 1},
		{key: "task:266:1:report", task: 266, place: "dsh", at: 1},
		{key: "task:418:0:owner", task: 418, place: "菜单", at: 0},
	})
	var got []string
	for _, hit := range hits {
		got = append(got, fmt.Sprintf("%s %s +%d", hit.key, hit.place, len(hit.more)))
	}
	want := []string{"task:418:3:report 菜单 +2", "chat:5 完整记录 +0", "chat:4 完整记录 +0", "task:266:1:report dsh +0"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("got %q\nwant %q", got, want)
	}
}

// TestFindSaysSearchingWhileHeyaLooks: with only the main chat's loaded words
// hidden, the box waits for heya instead of saying only the chat matched.
func TestFindSaysSearchingWhileHeyaLooks(t *testing.T) {
	h := newTestApp(t, findTaskAPI(), true)
	h.waitReady(t)
	h.a.findText, h.a.findAsked = "xcode", "xcode"
	s := h.a.state.Snapshot()
	h.a.findMainHidden = 2
	s.Find.Busy = true
	if got := h.a.findNote(s, 0); got != "正在搜索…" {
		t.Fatalf("heya 还没答就该写 Searching…：%q", got)
	}
	s.Find.Busy, s.Find.Query, s.Find.Err = false, "xcode", "timeout"
	if got := h.a.findNote(s, 0); got != "Heya 没有回应：timeout。再输入一次重试。" {
		t.Fatalf("heya 没答上该说原因：%q", got)
	}
	s.Find.Err = ""
	if got := h.a.findNote(s, 0); got != "只有主会话命中（2 条）：点「主会话」列出来。" {
		t.Fatalf("答完只剩主会话：%q", got)
	}
}

// TestFindReopensWithTheWordsSelected: the words left from last time come
// selected, so what is typed next replaces them.
func TestFindReopensWithTheWordsSelected(t *testing.T) {
	h := newTestApp(t, findTaskAPI(), true)
	h.waitReady(t)
	tt := h.chat(t)
	tt.Key(ui.Cmd, ui.KeyK)
	tt.Frame()
	tt.Type("443")
	tt.Frame()
	tt.Key(0, ui.KeyEscape)
	tt.Frame()
	tt.Key(ui.Cmd, ui.KeyK)
	tt.Frame()
	if !h.a.findOpen || h.a.findText != "443" {
		t.Fatalf("重开该留着上次的字：开 %v %q", h.a.findOpen, h.a.findText)
	}
	tt.Type("改")
	tt.Frame()
	if h.a.findText != "改" {
		t.Fatalf("重开后打字该换掉上次的字：%q", h.a.findText)
	}
	// Open, ⌘F only changes the scope and keeps the caret where it is.
	tt.Key(ui.Cmd, ui.KeyF)
	tt.Frame()
	tt.Type("登")
	tt.Frame()
	if h.a.findText != "改登" {
		t.Fatalf("框开着换范围不该全选：%q", h.a.findText)
	}
}

// TestFindListsATasksHits: the chosen row's hits, its task's others too,
// show on the right to read, 去会话 and 跳到这条 opening them; a click on the left only
// chooses; a closed task's row says so.
func TestFindListsATasksHits(t *testing.T) {
	api := findTaskAPI()
	api.tasks = append(api.tasks, heyaapi.Task{ID: 15, Title: "旧需求", Status: "closed", CreatedAt: at(-4)})
	api.search = func(query string) heyaapi.AppSearch {
		return heyaapi.AppSearch{Total: 3, Hits: []heyaapi.SearchHit{
			{Kind: "task", Task: 12, Title: "改登录页", At: at(-10), Who: "report", Text: "暗色下按钮也对了。"},
			{Kind: "task", Task: 12, Title: "改登录页", At: at(-60), Who: "report", Text: "改好了，按钮现在跟着 Theme 走。"},
			{Kind: "task", Task: 15, Title: "旧需求", At: at(-1), Who: "report", Text: "按钮的旧写法"},
		}}
	}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	tt := h.chat(t)
	tt.Key(ui.Cmd, ui.KeyK)
	tt.Type("按钮")
	askHeya(h, tt)
	mustClick(t, tt, "含已关闭 · 1")
	tt.Frame()
	if !tt.HasText("已关闭") || !tt.HasText("2 处命中") {
		t.Fatalf("关着的任务该标「已关闭」、多处的写 +1 more：%q", tt.Texts())
	}
	// The first row, task 12's, is chosen: both its hits are on the right.
	if !tt.HasText("2 处命中") || !tt.HasText("改好了，按钮现在跟着 Theme 走。") {
		t.Fatalf("右边该列出任务 12 的两处：%q", tt.Texts())
	}
	mustClick(t, tt, "回报: 按钮的旧写法")
	tt.Frame()
	if !h.a.findOpen || h.a.findPick != 1 || tt.HasText("改好了，按钮现在跟着 Theme 走。") {
		t.Fatalf("点左边只该换右边：开 %v 选 %d %q", h.a.findOpen, h.a.findPick, tt.Texts())
	}
	mustClick(t, tt, "回报: 暗色下按钮也对了。")
	tt.Frame()
	mustClick(t, tt, "跳到这条 回报 "+h.a.findWhenDay(at(-60), ""))
	tt.Frame()
	if h.a.findOpen || h.a.findSpot.sel != taskSel(12) || h.a.findSpot.at != at(-60) {
		t.Fatalf("点右边「跳到这条」该跳过去：开 %v %+v", h.a.findOpen, h.a.findSpot)
	}
	tt.Key(ui.Cmd, ui.KeyK)
	tt.Frame()
	mustClick(t, tt, "去会话")
	tt.Frame()
	if h.a.findOpen || h.a.findSpot.at != at(-10) {
		t.Fatalf("「去会话」该开到最新那条：开 %v %+v", h.a.findOpen, h.a.findSpot)
	}
}

// TestFindSideSkipsTheTitle: a task found by its title and its words lists
// the words on the right, and 去会话 opens the newest of them, not the task's
// end (codex-sol).
func TestFindSideSkipsTheTitle(t *testing.T) {
	api := findTaskAPI()
	api.search = func(query string) heyaapi.AppSearch {
		return heyaapi.AppSearch{Total: 2, Hits: []heyaapi.SearchHit{
			{Kind: "task", Task: 12, Title: "改登录页", At: at(-30), Who: "owner", Text: "登录页再看看暗色"},
			{Kind: "task", Task: 12, Title: "改登录页", At: at(-90), Who: "owner", Text: "登录页的按钮颜色改成主题色"},
		}}
	}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	tt := h.chat(t)
	tt.Key(ui.Cmd, ui.KeyK)
	tt.Type("登录页")
	askHeya(h, tt)
	if !tt.HasText("2 处命中") {
		t.Fatalf("右边该只数正文的两处：%q", tt.Texts())
	}
	mustClick(t, tt, "去会话")
	tt.Frame()
	if h.a.findOpen || h.a.findSpot.sel != taskSel(12) || h.a.findSpot.at != at(-30) {
		t.Fatalf("「去会话」该开到最新的正文：开 %v %+v", h.a.findOpen, h.a.findSpot)
	}
}

// TestFindClosedTaskShownSaysSo: in a closed task, its own words found say
// 已关闭 too (codex-sol).
func TestFindClosedTaskShownSaysSo(t *testing.T) {
	api := findTaskAPI()
	api.tasks[0].Status = "closed"
	api.task.Task.Status = "closed"
	h := newTestApp(t, api, true)
	h.waitReady(t)
	tt := h.main(t)
	mustClick(t, tt, "已关闭")
	tt.Frame()
	mustClick(t, tt, "改登录页")
	for i := 0; i < 5 && h.a.state.Snapshot().Task == nil; i++ {
		tt.Frame()
	}
	tt.Key(ui.Cmd, ui.KeyF)
	tt.Type("按钮")
	tt.Frame()
	if hits := h.a.findResults(h.a.state.Snapshot()); len(hits) == 0 {
		t.Fatal("关着的任务里也该搜得到")
	}
	if !tt.HasText("已关闭") {
		t.Fatalf("关着的任务里的命中该标「已关闭」：%q", tt.Texts())
	}
}

// TestFindFitsANarrowWindow: two sides still fit a 900-wide window
// (codex-sol).
func TestFindFitsANarrowWindow(t *testing.T) {
	api := findTaskAPI()
	api.tasks = append(api.tasks, heyaapi.Task{ID: 15, Title: "旧需求", Status: "closed", CreatedAt: at(-4)})
	api.search = func(query string) heyaapi.AppSearch {
		return heyaapi.AppSearch{Total: 1, Hits: []heyaapi.SearchHit{{Kind: "task", Task: 15, Title: "旧需求", At: at(-1), Who: "report", Text: "按钮的旧写法"}}}
	}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.a.sel = selChat
	tt := ui.NewTester(h.a.mainView, 900, 760)
	tt.Key(ui.Cmd, ui.KeyK)
	tt.Type("按钮")
	askHeya(h, tt)
	mustClick(t, tt, "含已关闭 · 1") // fails when it is outside the window
	tt.Frame()
	mustClick(t, tt, "去会话")
}

// TestFindLongPreviewStaysInside: a long preview scrolls inside the box,
// whose foot stays in the window.
func TestFindLongPreviewStaysInside(t *testing.T) {
	api := findTaskAPI()
	long := strings.Repeat("搜索弹窗的整体样式改好了，大家提得最多的几处都改了。", 30)
	var hits []heyaapi.SearchHit
	for k := 0; k < 6; k++ {
		hits = append(hits, heyaapi.SearchHit{Kind: "task", Task: 12, Title: "改登录页", At: at(-k*5 - 1), Who: "report", Text: long})
	}
	api.search = func(query string) heyaapi.AppSearch { return heyaapi.AppSearch{Total: len(hits), Hits: hits} }
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.a.sel = selChat
	tt := ui.NewTester(h.a.mainView, 1280, 760)
	tt.Key(ui.Cmd, ui.KeyK)
	tt.Type("弹窗")
	askHeya(h, tt)
	mustClick(t, tt, "点左边一条在右边预览") // the foot: outside the window, the click fails
}

// TestFindOnlyClosed: 只看已关闭 lists the closed tasks' hits alone; a folder
// with no match says so, not that the main chat matched.
func TestFindOnlyClosed(t *testing.T) {
	api := findTaskAPI()
	api.tasks = append(api.tasks, heyaapi.Task{ID: 15, Title: "旧需求", Status: "closed", CreatedAt: at(-4)})
	api.search = func(query string) heyaapi.AppSearch {
		return heyaapi.AppSearch{Total: 3, Hits: []heyaapi.SearchHit{
			{Kind: "chat", ID: 21, At: at(-2), Who: "heya", Text: "周报的 Theme"},
			{Kind: "task", Task: 12, Title: "改登录页", At: at(-10), Who: "report", Text: "暗色下按钮也对了。"},
			{Kind: "task", Task: 15, Title: "旧需求", At: at(-1), Who: "report", Text: "按钮的旧写法"},
		}}
	}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	tt := h.chat(t)
	tt.Key(ui.Cmd, ui.KeyK)
	tt.Type("按钮")
	askHeya(h, tt)
	mustClick(t, tt, "只看已关闭")
	tt.Frame()
	hits := h.a.findResults(h.a.state.Snapshot())
	if len(hits) != 1 || hits[0].task != 15 {
		t.Fatalf("只看已关闭该只剩任务 15：%+v", hits)
	}
	mustClick(t, tt, "开着的")
	tt.Frame()
	if hits := h.a.findResults(h.a.state.Snapshot()); len(hits) != 1 || hits[0].task != 12 {
		t.Fatalf("开着的该只剩任务 12：%+v", hits)
	}
	// Task 13's folder has no 按钮; the main chat's word is no excuse.
	h.a.findDir = "/Users/example/code/react-h5-app"
	tt.Frame()
	if note := h.a.findNote(h.a.state.Snapshot(), 0); !strings.Contains(note, "react-h5-app 下的任务里没有命中") {
		t.Fatalf("目录里没有命中该照直说：%q", note)
	}
}

// TestFindOnlyClosedKeepsTheShownTask: in a closed task, its own words stay
// under 只看已关闭 (codex-sol).
func TestFindOnlyClosedKeepsTheShownTask(t *testing.T) {
	api := findTaskAPI()
	api.tasks[0].Status = "closed"
	api.task.Task.Status = "closed"
	h := newTestApp(t, api, true)
	h.waitReady(t)
	tt := h.main(t)
	mustClick(t, tt, "已关闭")
	tt.Frame()
	mustClick(t, tt, "改登录页")
	for i := 0; i < 5 && h.a.state.Snapshot().Task == nil; i++ {
		tt.Frame()
	}
	tt.Key(ui.Cmd, ui.KeyK)
	tt.Type("暗色下")
	tt.Frame()
	mustClick(t, tt, "只看已关闭")
	tt.Frame()
	if hits := h.a.findResults(h.a.state.Snapshot()); len(hits) == 0 || hits[0].task != 12 {
		t.Fatalf("当前这个已关闭任务的正文该留着：%+v", hits)
	}
}

// TestFindFoldersFollowTheWords: with words, the folders row lists the
// folders of the tasks found under the open or closed choice, with how many
//.
func TestFindFoldersFollowTheWords(t *testing.T) {
	api := findTaskAPI()
	h5 := "/Users/example/code/react-h5-app"
	api.tasks = append(api.tasks,
		heyaapi.Task{ID: 14, Title: "活动页", Status: "closed", CreatedAt: at(-5), Dir: h5},
		heyaapi.Task{ID: 16, Title: "heya 修 bug", Status: "idle", CreatedAt: at(-3), Dir: "/Users/example/code/ai/heya"})
	api.search = func(query string) heyaapi.AppSearch {
		return heyaapi.AppSearch{Total: 2, Hits: []heyaapi.SearchHit{
			{Kind: "task", Task: 13, Title: "整理周报", At: at(-2), Who: "report", Text: "周报的按钮"},
			{Kind: "task", Task: 14, Title: "活动页", At: at(-1), Who: "report", Text: "活动页的按钮"},
		}}
	}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	tt := h.chat(t)
	tt.Key(ui.Cmd, ui.KeyK)
	tt.Frame()
	if !tt.HasText("heya · 1") {
		t.Fatalf("没打字时照旧列开着的目录：%q", tt.Texts())
	}
	tt.Type("按钮")
	askHeya(h, tt)
	if !tt.HasText("react-h5-app · 1") || tt.HasText("heya · 1") {
		t.Fatalf("打字后只列有命中的目录、数开着的：%q", tt.Texts())
	}
	mustClick(t, tt, "含已关闭 · 1")
	tt.Frame()
	if !tt.HasText("react-h5-app · 2") {
		t.Fatalf("含已关闭时把关了的也数上：%q", tt.Texts())
	}
	mustClick(t, tt, "只看已关闭")
	tt.Frame()
	if !tt.HasText("react-h5-app · 1") {
		t.Fatalf("只看已关闭时只数关了的：%q", tt.Texts())
	}
}
