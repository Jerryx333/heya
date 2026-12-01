package main

import (
	"bytes"
	"context"
	"fmt"
	"image"
	"image/color"
	imagepng "image/png"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"
	"unicode/utf8"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
)

func sampleConversation() []heyaapi.SessionMessage {
	return []heyaapi.SessionMessage{
		{Seq: 1, At: at(-6), Role: "owner", Text: "支持热更新吗？"},
		{Seq: 2, At: at(-6), Role: "agent", Text: "先查一下现在各部分是怎么更新的，再回答。"},
		{Seq: 3, At: at(-6), Role: "command", Text: "ls ~/go/pkg/mod/github.com/egoist/mygo@v0.7.1"},
		{Seq: 4, At: at(-6), Role: "command", Text: "grep -n \"mygo dev\" docs/cli.md"},
		{Seq: 5, At: at(-5), Role: "command", Text: "sed -n 1,40p docs/updates.md"},
		{Seq: 6, At: at(-5), Role: "agent", Text: "现在不支持。各部分的情况不一样：\n\n- **Heya Mac App**：不支持。每次更新都是重新打包、退出旧 App、换掉 `~/Applications/Heya.app` 再打开，不丢配对。\n- **daemon**：不支持。改了代码或配置都要重启，中间会断几秒。\n- **hook 脚本**：相当于热更新。每次触发都会重新读一遍 `hook.sh`。\n\n比自动更新便宜的做法：写一个本机脚本，一条命令完成「从 main 打包、退出、替换、打开」。"},
		{Seq: 7, At: at(-2), Role: "owner", Text: "写一个本机脚本，一条命令完成「从 main 打包、退出、替换、打开」"},
		{Seq: 8, At: at(-1), Role: "command", Text: "bash apps/desktop/scripts/update-local.sh"},
		{Seq: 9, At: at(-1), Role: "note", Text: "Background command \"打包 Heya\" completed (exit code 0)"},
		{Seq: 10, At: at(0), Role: "agent", Text: "脚本已提交推送。以后更新 App 只要一条命令：`apps/desktop/scripts/update-local.sh`。"},
	}
}

// TestSessionPaneIsAConversation: an open session reads as a chat — the
// owner's words, the replies, the commands folded — with Terminal one click
// away; with HEYA_SHOT set it saves the picture.
func TestSessionPaneIsAConversation(t *testing.T) {
	sessions := ownerSessions()
	api := &testAPI{sessions: heyaapi.SessionsResponse{Sessions: sessions},
		messages: map[string]heyaapi.SessionMessages{"2222222222222222": {Messages: sampleConversation()}}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.a.state.RefreshSessions(context.Background())
	tt := h.main(t)
	tt.Frame()
	mustClick(t, tt, "热更新方案")
	h.waitUntil(t, "conversation read", func(s appstate.Snapshot) bool { return len(s.Terminal.Messages) > 0 })
	tt.Frame()
	for _, label := range []string{"支持热更新吗？", "3 条命令", "1 条命令", "Background command \"打包 Heya\" completed (exit code 0)"} {
		mustLabel(t, tt, label)
	}
	if tt.HasText("❯ plain screen") {
		t.Fatal("the terminal shows over the conversation")
	}
	mustClick(t, tt, "3 条命令")
	tt.Frame()
	if !tt.HasText("$ sed -n 1,40p docs/updates.md") {
		t.Fatal("the commands did not open")
	}
	// Open, the commands push the fold above the pane's top: scroll back
	// to it, as one would (mygo clicks only what shows).
	tt.Scroll(700, 300, 0, -2000)
	tt.Frame()
	mustClick(t, tt, "3 条命令")
	tt.Frame()
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		saveShot(t, tt, filepath.Join(dir, "session-chat.png"))
	}

}

// TestSessionWithoutConversationSaysWhy: no transcript yet keeps the terminal
// and says when the conversation will show.
func TestSessionWithoutConversationSaysWhy(t *testing.T) {
	api := &testAPI{sessions: heyaapi.SessionsResponse{Sessions: ownerSessions()}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.a.state.RefreshSessions(context.Background())
	tt := h.main(t)
	tt.Frame()
	mustClick(t, tt, "热更新方案")
	h.waitUntil(t, "read", func(s appstate.Snapshot) bool { return s.Terminal.MessagesLoaded })
	tt.Frame()
	mustLabel(t, tt, "还没有对话记录。这个会话发出下一条消息后就会显示。")
	if hasLabel(tt, "终端") {
		t.Fatal("no conversation to switch back to")
	}
}

func TestConversationBlocksFoldCommandsAndStampTurns(t *testing.T) {
	blocks := conversationBlocks(sampleConversation())
	var shape []string
	for _, b := range blocks {
		item := b.role
		if b.role == "command" {
			item += strconv.Itoa(len(b.messages))
		}
		if b.stamp {
			item += "@"
		}
		shape = append(shape, item)
	}
	if want := "owner agent command3 agent@ owner command1 note agent@"; strings.Join(shape, " ") != want {
		t.Fatal(shape)
	}
}

// TestThinkingFoldsAndOpens: thinking in a row is one Thinking line
// that does not move a reply's time, and its words show only once opened.
func TestThinkingFoldsAndOpens(t *testing.T) {
	messages := []heyaapi.SessionMessage{
		{Seq: 1, At: at(-3), Role: "owner", Text: "今天上海天气"},
		{Seq: 2, At: at(-3), Role: "thinking", Text: "先查网页"},
		{Seq: 3, At: at(-2), Role: "command", Text: "curl wttr.in"},
		{Seq: 4, At: at(-1), Role: "thinking", Text: "数据有了，简短回答"},
		{Seq: 5, At: at(-1), Role: "thinking", Text: "换算成上海时间"},
		{Seq: 6, At: at(0), Role: "agent", Text: "晴，最高 22 度。"},
	}
	var shape []string
	for _, b := range conversationBlocks(messages) {
		item := b.role + strconv.Itoa(len(b.messages))
		if b.stamp {
			item += "@"
		}
		shape = append(shape, item)
	}
	if want := "owner1 thinking1 command1 thinking2 agent1@"; strings.Join(shape, " ") != want {
		t.Fatal(shape)
	}
	api := &testAPI{sessions: heyaapi.SessionsResponse{Sessions: ownerSessions()},
		messages: map[string]heyaapi.SessionMessages{"2222222222222222": {Messages: messages}}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.a.state.RefreshSessions(context.Background())
	tt := h.main(t)
	tt.Frame()
	mustClick(t, tt, "热更新方案")
	h.waitUntil(t, "conversation read", func(s appstate.Snapshot) bool { return len(s.Terminal.Messages) > 0 })
	tt.Frame()
	mustLabel(t, tt, "晴，最高 22 度。")
	if tt.HasText("数据有了，简短回答") || tt.HasText("先查网页") {
		t.Fatal("thinking shows before it is opened")
	}
	mustClick(t, tt, "思考过程")
	tt.Frame()
	if !tt.HasText("先查网页") {
		t.Fatalf("the thinking did not open: %q", tt.Texts())
	}
	if tt.HasText("换算成上海时间") {
		t.Fatal("opening one Thinking opened the other")
	}
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		saveShot(t, tt, filepath.Join(dir, "session-thinking.png"))
	}
	mustClick(t, tt, "思考过程")
	tt.Frame()
	if tt.HasText("先查网页") {
		t.Fatal("the thinking did not fold again")
	}
}

// TestDoneSessionWithoutConversation: an ended session found no transcript:
// its last reply, labelled, and no promise of a next message or a terminal.
func TestDoneSessionWithoutConversation(t *testing.T) {
	sessions := ownerSessions()
	sessions[1].Summary = strings.Repeat("字", 120)
	api := &testAPI{sessions: heyaapi.SessionsResponse{Sessions: sessions}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.a.state.RefreshSessions(context.Background())
	tt := h.main(t)
	tt.Frame()
	h.a.selectOwnerSession(sessions[1])
	h.waitUntil(t, "read", func(s appstate.Snapshot) bool { return s.Terminal.MessagesLoaded })
	tt.Frame()
	mustLabel(t, tt, "找不到这个会话的对话记录。")
	mustLabel(t, tt, "最后回复 · 前 120 个字")
	for _, text := range []string{"还没有对话记录"} {
		if tt.HasText(text) {
			t.Fatalf("%q on a session that is done", text)
		}
	}
}

// TestPastedImagesShowUnderTheBubble: the owner's pasted images show as
// thumbnails that open large; one that cannot be fetched says Image.
// The images the owner sent a task show as thumbnails, not as "1 image"
//; a click shows one large.
func TestSentImagesShowAsThumbnails(t *testing.T) {
	var png bytes.Buffer
	if err := imagepng.Encode(&png, image.NewRGBA(image.Rect(0, 0, 80, 50))); err != nil {
		t.Fatal(err)
	}
	api := &testAPI{tasks: []heyaapi.Task{{ID: 7, Title: "看图", Status: "running", CreatedAt: at(-30)}},
		downloads: map[string][]byte{"att-1": png.Bytes()}}
	api.task = heyaapi.TaskDetail{Task: heyaapi.Task{ID: 7, Title: "看图", Status: "running", CreatedAt: at(-30)},
		Timeline: []heyaapi.TaskTimelineEntry{{Kind: "owner", At: at(-5), Text: "这是要我干嘛",
			Attachments: []heyaapi.Attachment{{ID: "att-1", Mime: "image/png"}, {ID: "gone", Mime: "image/png"}}}}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	tt := h.main(t)
	mustClick(t, tt, "看图")
	h.waitUntil(t, "读到任务详情", func(s appstate.Snapshot) bool { return s.Task != nil })
	deadline := time.Now().Add(3 * time.Second)
	for tt.Frame(); tt.Click("查看图片 1") != nil && time.Now().Before(deadline); tt.Frame() {
		time.Sleep(20 * time.Millisecond)
	}
	if !h.a.imageOpen || h.a.imageShown == nil {
		t.Errorf("没有能点开的缩略图：%q", tt.Texts())
	}
	h.a.imageOpen = false
	tt.Frame()
	if tt.HasText("1 image") || tt.HasText("2 images") {
		t.Errorf("图片还写成个数：%q", tt.Texts())
	}
	if !tt.HasText("这是要我干嘛") || !tt.HasText("图片") {
		t.Errorf("文字或取不到的图没显示：%q", tt.Texts())
	}
}

func TestPastedImagesShowInTheBubble(t *testing.T) {
	var png bytes.Buffer
	picture := image.NewRGBA(image.Rect(0, 0, 320, 200))
	for x := 0; x < 320; x++ {
		for y := 0; y < 200; y++ {
			picture.Set(x, y, color.RGBA{uint8(x), uint8(y), 180, 255})
		}
	}
	if err := imagepng.Encode(&png, picture); err != nil {
		t.Fatal(err)
	}
	ref := "0a3c2952-2e98-4349-937d-97ea54663558"
	messages := sampleConversation()
	messages[0].Text, messages[0].Ref, messages[0].Images = "[Image #1] [Image #2] 支持热更新吗？", ref, 2
	api := &testAPI{sessions: heyaapi.SessionsResponse{Sessions: ownerSessions()},
		messages: map[string]heyaapi.SessionMessages{"2222222222222222": {Messages: messages}},
		images:   map[string][]byte{ref + "/0": png.Bytes()}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.a.state.RefreshSessions(context.Background())
	tt := h.main(t)
	tt.SetSize(1120, 1400) // the message with the image fully in view
	tt.Frame()
	mustClick(t, tt, "热更新方案")
	h.waitUntil(t, "conversation read", func(s appstate.Snapshot) bool { return len(s.Terminal.Messages) > 0 })
	tt.Frame()
	tt.Frame()
	if !hasLabel(tt, "查看 图片 1") || !tt.HasText("图片") {
		t.Fatal("the thumbnail or the placeholder is missing")
	}
	// The pictures sit above the words.
	thumb, okThumb := tt.Find("查看 图片 1")
	words, okWords := tt.Find("[Image #1] [Image #2] 支持热更新吗？")
	if !okThumb || !okWords || thumb.Y >= words.Y {
		t.Fatalf("the image is not above the words: %v %v %q", thumb, words, tt.Texts())
	}
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		saveShot(t, tt, filepath.Join(dir, "session-images.png"))
	}
	mustClick(t, tt, "查看 图片 1")
	tt.Frame()
	if !h.a.imageOpen || h.a.imageShown == nil {
		t.Fatal("the image did not open large")
	}
}

func TestQuoteLines(t *testing.T) {
	text := withQuote("第一行\n第二行", "就按这个做")
	if text != "> 第一行\n> 第二行\n\n就按这个做" {
		t.Fatalf("%q", text)
	}
	quote, body := splitQuote(text)
	if quote != "第一行\n第二行" || body != "就按这个做" {
		t.Fatalf("%q %q", quote, body)
	}
	if long := withQuote(strings.Repeat("字", 700), "好"); utf8.RuneCountInString(long) > quoteLimit+10 {
		t.Fatal("the quote is not clipped")
	}
	if q, b := splitQuote("没有引用"); q != "" || b != "没有引用" {
		t.Fatal(q, b)
	}
}

// TestSelectingCopies: letting go of a selection in the conversation puts
// it on the clipboard.
func TestSelectingCopies(t *testing.T) {
	api := &testAPI{sessions: heyaapi.SessionsResponse{Sessions: ownerSessions()},
		messages: map[string]heyaapi.SessionMessages{"2222222222222222": {Messages: sampleConversation()}}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.a.state.RefreshSessions(context.Background())
	tt := h.main(t)
	tt.Frame()
	mustClick(t, tt, "热更新方案")
	h.waitUntil(t, "conversation read", func(s appstate.Snapshot) bool { return len(s.Terminal.Messages) > 0 })
	tt.Frame()
	const words = "现在不支持。各部分的情况不一样："
	reply, ok := tt.Find(words)
	if !ok {
		t.Fatal("no reply")
	}
	tt.SetClipboard("")
	y := reply.Y + reply.H/2
	tt.Press(reply.X+1, y)
	tt.Move(reply.X+60, y)
	tt.Frame()
	if tt.Clipboard() != "" {
		t.Fatal("copied while still selecting")
	}
	tt.Move(reply.X+150, y)
	tt.Release(reply.X+150, y)
	tt.Frame()
	tt.Advance(selectionSettle)
	tt.Frame()
	if got := tt.Clipboard(); got == "" || !strings.HasPrefix(words, got) {
		t.Fatalf("clipboard %q", got)
	}
}

// TestSelectingCopiesTheRestOfTheSession: a note, the commands run and the
// terminal's screen copy themselves as a message does (// 「会话要支持选择复制到剪切板」); a selection held while the screen changes
// under it is not copied again each read.
func TestSelectingCopiesTheRestOfTheSession(t *testing.T) {
	api := &testAPI{sessions: heyaapi.SessionsResponse{Sessions: ownerSessions()},
		messages: map[string]heyaapi.SessionMessages{"2222222222222222": {Messages: sampleConversation()[6:]}}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.a.state.RefreshSessions(context.Background())
	tt := h.main(t)
	tt.Frame()
	mustClick(t, tt, "热更新方案")
	h.waitUntil(t, "conversation read", func(s appstate.Snapshot) bool { return len(s.Terminal.Messages) > 0 })
	tt.Frame()
	mustClick(t, tt, "1 条命令")
	tt.Frame()
	selectSettled := func(words string) string {
		t.Helper()
		el, ok := tt.Find(words)
		if !ok {
			t.Fatalf("no %q: %q", words, tt.Texts())
		}
		tt.SetClipboard("")
		y := el.Y + el.H/2
		tt.Press(el.X+1, y)
		tt.Move(el.X+60, y)
		tt.Release(el.X+60, y)
		tt.Frame()
		tt.Advance(selectionSettle)
		tt.Frame()
		return tt.Clipboard()
	}
	for _, words := range []string{"$ bash apps/desktop/scripts/update-local.sh", "Background command \"打包 Heya\" completed (exit code 0)"} {
		if got := selectSettled(words); got == "" || !strings.HasPrefix(words, got) {
			t.Fatalf("selecting %q copied %q", words, got)
		}
	}

}

// TestSelectingCopiesInChatAndTasks: the main chat's and a task's messages
// copy themselves as a session's do, and Copied shows over the box that
// they did.
func TestSelectingCopiesInChatAndTasks(t *testing.T) {
	const asked, replied = "帮我看一下今天的提交记录", "今天一共提交了三次，都在 apps/desktop 下面。"
	const report, told = "已经在真实数据上生效，截图发你了。", "顺便把截图也发一份到群里"
	task := heyaapi.Task{ID: 7, Title: "整理本周提交", Status: "running", CreatedAt: at(-30)}
	api := &testAPI{history: heyaapi.HistoryPage{Oldest: 1, Watermark: 3, Events: []heyaapi.Event{
		// Newest first; the left column shows the newest under Main chat.
		{ID: 3, Kind: "in", Via: "app", Text: "好的", CreatedAt: at(0)},
		{ID: 2, Kind: "out", Type: "reply", Text: replied, CreatedAt: at(-1)},
		{ID: 1, Kind: "in", Via: "app", Text: asked, CreatedAt: at(-2)},
	}}, tasks: []heyaapi.Task{task}}
	api.task = heyaapi.TaskDetail{Task: task, Timeline: []heyaapi.TaskTimelineEntry{
		{Kind: "owner", At: at(-3), Text: told},
		{Kind: "review", At: at(-1), Text: report},
	}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	tt := h.main(t)
	tt.Frame()
	selectSettled := func(words string) string {
		t.Helper()
		el, ok := tt.Find(words)
		if !ok {
			t.Fatalf("no %q: %q", words, tt.Texts())
		}
		tt.SetClipboard("")
		y := el.Y + el.H/2
		tt.Press(el.X+1, y)
		tt.Move(el.X+60, y)
		tt.Release(el.X+60, y)
		tt.Frame()
		if tt.HasText("已复制") {
			t.Fatal("Copied while still selecting")
		}
		tt.Advance(selectionSettle)
		tt.Frame()
		hint, ok := tt.Find("已复制")
		if !ok {
			t.Fatalf("no Copied after selecting %q", words)
		}
		// Over the box's top right corner, not at the bottom
		// of the window: above the paperclip's row, far to its right.
		clip, _ := tt.Find("添加文件")
		if hint.Y+hint.H > clip.Y-40 || hint.X < clip.X+400 {
			t.Fatalf("Copied at %+v, the paperclip at %+v", hint, clip)
		}
		tt.Advance(copiedShown + time.Second)
		tt.Frame()
		return tt.Clipboard()
	}
	openFullRecord(t, h, tt)
	h.waitUntil(t, "history", func(s appstate.Snapshot) bool { return len(s.Events) > 0 })
	tt.Frame()
	mustClick(t, tt, "整理本周提交")
	h.waitUntil(t, "task", func(s appstate.Snapshot) bool { return s.Task != nil })
	tt.Frame()
	for _, words := range []string{told, report} {
		if got := selectSettled(words); got == "" || !strings.HasPrefix(words, got) {
			t.Fatalf("selecting %q copied %q", words, got)
		}
	}
	openFullRecord(t, h, tt)
	tt.Frame()
	for _, words := range []string{asked, replied} {
		if got := selectSettled(words); got == "" || !strings.HasPrefix(words, got) {
			t.Fatalf("selecting %q copied %q", words, got)
		}
	}
}

// TestOpenedSessionShowsItsEnd: a session opens at its last message, even
// after the owner scrolled up in the one open before, and again when opened
// a second time.
func TestOpenedSessionShowsItsEnd(t *testing.T) {
	long := func(prefix string) []heyaapi.SessionMessage {
		var list []heyaapi.SessionMessage
		for i := 1; i <= 40; i++ {
			list = append(list, heyaapi.SessionMessage{Seq: i, At: at(i - 40), Role: "agent", Text: fmt.Sprintf("%s 第 %d 段：%s", prefix, i, strings.Repeat("内容 ", 30))})
		}
		return list
	}
	api := &testAPI{sessions: heyaapi.SessionsResponse{Sessions: ownerSessions()},
		messages: map[string]heyaapi.SessionMessages{"2222222222222222": {Messages: long("甲")}, "0123456789abcdef": {Messages: long("乙")}}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.a.state.RefreshSessions(context.Background())
	tt := h.main(t)
	tt.Frame()
	open := func(label, prefix string) {
		t.Helper()
		mustClick(t, tt, label)
		h.waitUntil(t, label, func(s appstate.Snapshot) bool {
			return len(s.Terminal.Messages) > 0 && strings.HasPrefix(s.Terminal.Messages[0].Text, prefix)
		})
		tt.Frame()
		tt.Advance(time.Second)
		if !tt.HasText(prefix + " 第 40 段") {
			t.Fatalf("%s did not open at its end: %q", label, tt.Texts())
		}
	}
	open("热更新方案", "甲")
	// Up to the top of it.
	for i := 0; i < 30; i++ {
		tt.Scroll(700, 400, 0, -2000)
	}
	tt.Frame()
	if tt.HasText("甲 第 40 段") {
		t.Fatalf("scrolling up did not leave the end: %q", tt.Texts())
	}
	open("审查命令", "乙")
	tt.Scroll(700, 400, 0, -4000)
	tt.Frame()
	open("热更新方案", "甲")
}

// TestMainChatOpensAtItsEnd: the main chat opens at its last message, even
// after the owner scrolled up in it and went elsewhere (the row in the
// sidebar previews the last one, so the one before it is what is checked).
func TestMainChatOpensAtItsEnd(t *testing.T) {
	var events []heyaapi.Event
	for i := 40; i >= 1; i-- {
		events = append(events, heyaapi.Event{ID: int64(i), Kind: "out", Type: "reply", Text: fmt.Sprintf("第 %d 条回复：%s", i, strings.Repeat("内容 ", 30)), CreatedAt: at(i - 40)})
	}
	api := &testAPI{history: heyaapi.HistoryPage{Oldest: 1, Watermark: 40, Events: events},
		sessions: heyaapi.SessionsResponse{Sessions: ownerSessions()}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.a.state.RefreshSessions(context.Background())
	tt := h.main(t)
	tt.Frame()
	openFullRecord(t, h, tt)
	h.waitUntil(t, "history", func(s appstate.Snapshot) bool { return len(s.Events) > 0 })
	tt.Frame()
	tt.Advance(time.Second)
	if !tt.HasText("第 39 条回复") {
		t.Fatalf("the chat did not open at its end: %q", tt.Texts())
	}
	for i := 0; i < 30; i++ {
		tt.Scroll(700, 400, 0, -2000)
	}
	tt.Frame()
	if tt.HasText("第 39 条回复") {
		t.Fatalf("scrolling up did not leave the end: %q", tt.Texts())
	}
	mustClick(t, tt, "热更新方案")
	tt.Frame()
	openFullRecord(t, h, tt)
	tt.Frame()
	tt.Advance(time.Second)
	if !tt.HasText("第 39 条回复") {
		t.Fatalf("the chat did not open at its end again: %q", tt.Texts())
	}
}
