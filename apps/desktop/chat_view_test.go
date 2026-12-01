package main

import (
	"bytes"
	"image"
	imagepng "image/png"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"heya/apps/desktop/internal/heyaapi"
)

// TestChatNamesAScheduledJob: a scheduled job's run is a quiet line with its
// name, not its prompt in a bubble as if the owner had typed it (// 2026-10-31「主会话现在我都不想看了」); without a name it says only that.
func TestChatNamesAScheduledJob(t *testing.T) {
	api := &testAPI{history: heyaapi.HistoryPage{Oldest: 40, Watermark: 42, Events: []heyaapi.Event{
		{ID: 42, Kind: "in", Outlet: "discord-home", Via: "schedule", Text: "[定时任务 x] 本条是老板在配置里排好的定时任务。\n跑一下", CreatedAt: at(-1)},
		{ID: 41, Kind: "out", Outlet: "discord-home", Type: "reply", Text: "GitHub 精选 2026-10-31", CreatedAt: at(-2)},
		{ID: 40, Kind: "in", Outlet: "discord-home", Via: "schedule", Schedule: "GitHub 每日精选", CreatedAt: at(-3),
			Text: "[定时任务 github_daily] 本条是老板在配置里排好的定时任务，到点由系统发来，不是老板此刻的输入。\nGitHub 每日精选。1）取当天热门：curl -sL 'https://github.com/trending'"},
	}}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	tt := h.chat(t)
	mustLabel(t, tt, "定时任务 · GitHub 每日精选")
	mustLabel(t, tt, "定时任务")
	mustLabel(t, tt, "GitHub 精选 2026-10-31")
	if tt.HasText("curl -sL") || tt.HasText("本条是老板在配置里排好的定时任务") || tt.HasText("跑一下") {
		t.Errorf("定时任务的提示词进了聊天：%q", tt.Texts())
	}
}

// TestChatSaysWhatEachTaskReplySays: heya's replies about tasks are a line per
// task saying what the reply says about it, not 「有新回报」; the tasks it says
// the same of share a line, lines in a row are one block, and a line opens
// its first task. A heya that sends no sentence still gets 「有新回报」.
func TestChatSaysWhatEachTaskReplySays(t *testing.T) {
	together := "这批回报我核对完了：#122、#124 都已完成。"
	api := &testAPI{
		tasks: []heyaapi.Task{
			{ID: 122, Title: "改读接口", Status: "idle", CreatedAt: at(-60)},
			{ID: 124, Title: "选择复制", Status: "idle", CreatedAt: at(-60)},
			{ID: 131, Title: "停在页底", Status: "idle", CreatedAt: at(-60)},
			{ID: 133, Title: "派单默认", Status: "idle", CreatedAt: at(-60)},
		},
		history: heyaapi.HistoryPage{Oldest: 50, Watermark: 53, Events: []heyaapi.Event{
			{ID: 53, Kind: "out", Type: "reply", Text: "合进 main 了。", Tasks: []int64{133}, CreatedAt: at(-1)},
			{ID: 52, Kind: "in", Outlet: "app", Via: "app", Text: "好的", CreatedAt: at(-2)},
			{ID: 51, Kind: "out", Type: "reply", Text: together, Tasks: []int64{122, 124}, CreatedAt: at(-3),
				TaskLines: []heyaapi.TaskLine{{Task: 122, Line: together}, {Task: 124, Line: together}}},
			{ID: 50, Kind: "out", Type: "reply", Text: "#131 停在页底：第二轮核对通过。\n\n- 三个提交已推", Tasks: []int64{131}, CreatedAt: at(-4),
				TaskLines: []heyaapi.TaskLine{{Task: 131, Line: "#131 停在页底：第二轮核对通过。"}}},
		}},
	}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	var blocks [][]string
	for _, row := range h.a.chatRows(h.a.state.Snapshot()) {
		if row.kind == chatTasks {
			var lines []string
			for _, line := range row.items {
				lines = append(lines, taskNumbers(line.tasks)+" "+taskLineText(line))
			}
			blocks = append(blocks, lines)
		}
	}
	want := [][]string{{"#131 停在页底：第二轮核对通过。", "#122 #124 " + together}, {"#133 派单默认 · 有新回报"}}
	if !reflect.DeepEqual(blocks, want) {
		t.Fatalf("聊天里的任务行：%q", blocks)
	}
	tt := h.chat(t)
	mustLabel(t, tt, "停在页底：第二轮核对通过。")
	mustLabel(t, tt, "#122 #124")
	if tt.HasText("三个提交已推") || tt.HasText("打开 ›") {
		t.Errorf("任务的回复在聊天里展开了，或者还写着 Open：%q", tt.Texts())
	}
	mustClick(t, tt, "停在页底：第二轮核对通过。")
	if h.a.sel != taskSel(131) {
		t.Fatal("点了没打开任务")
	}
}

// TestChatShowsHeyasImages: a picture heya sent shows under its words as a
// thumbnail that opens large, not as a note to see it elsewhere; heya's rows
// carry no tag of where they were sent, the owner's still do.
func TestChatShowsHeyasImages(t *testing.T) {
	var png bytes.Buffer
	if err := imagepng.Encode(&png, image.NewRGBA(image.Rect(0, 0, 80, 50))); err != nil {
		t.Fatal(err)
	}
	api := &testAPI{downloads: map[string][]byte{"att-9": png.Bytes()},
		history: heyaapi.HistoryPage{Oldest: 60, Watermark: 61, Events: []heyaapi.Event{
			{ID: 61, Kind: "out", Outlet: "discord-home", Type: "image", Text: "#133 新任务页", CreatedAt: at(-1),
				Attachments: []heyaapi.Attachment{{ID: "att-9", Mime: "image/png", Size: int64(png.Len()), Name: "image.png"}}},
			{ID: 60, Kind: "in", Outlet: "discord-home", Via: "discord", Text: "截个图看看", CreatedAt: at(-2)},
		}}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	tt := h.chat(t)
	deadline := time.Now().Add(3 * time.Second)
	for tt.Frame(); tt.Click("查看图片 1") != nil && time.Now().Before(deadline); tt.Frame() {
		time.Sleep(20 * time.Millisecond)
	}
	if !h.a.imageOpen || h.a.imageShown == nil {
		t.Errorf("heya 发的图没有能点开的缩略图：%q", tt.Texts())
	}
	h.a.imageOpen = false
	tt.Frame()
	mustLabel(t, tt, "#133 新任务页")
	if tt.HasText("Mac 上还看不了") {
		t.Errorf("还写着 Mac 上看不了：%q", tt.Texts())
	}
	tags := 0
	for _, text := range tt.Texts() {
		if text == "主频道" {
			tags++
		}
	}
	if tags != 1 {
		t.Errorf("「主频道」该只标在用户那条上：%q", tt.Texts())
	}
}

// TestChatFoldsALongScheduledReply: a long reply to scheduled jobs shows the
// start the server picked until opened, and folds again (// 「按你的建议做」); a reply without one is whole.
func TestChatFoldsALongScheduledReply(t *testing.T) {
	digest := "**GitHub 精选 2026-10-31**\n\nlightpanda-io/browser（Zig）\n给 AI 自动化用的无界面浏览器\n\nKeygraphHQ/shannon（TypeScript）\n读源码找攻击路径的渗透测试工具"
	api := &testAPI{history: heyaapi.HistoryPage{Oldest: 69, Watermark: 72, Events: []heyaapi.Event{
		{ID: 72, Kind: "out", Outlet: "discord-home", Type: "reply", Text: "好的，明天再看。\n\n还有一段。", CreatedAt: at(-1)},
		{ID: 71, Kind: "out", Outlet: "discord-home", Type: "reply", Text: digest, CreatedAt: at(-2),
			Excerpt: "**GitHub 精选 2026-10-31**\n\nlightpanda-io/browser（Zig）\n给 AI 自动化用的无界面浏览器"},
		{ID: 70, Kind: "in", Outlet: "discord-home", Via: "schedule", Schedule: "GitHub 每日精选", Text: "[定时任务 github_daily] …", CreatedAt: at(-3)},
	}}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	tt := h.chat(t)
	if !tt.HasText("给 AI 自动化用的无界面浏览器") || tt.HasText("读源码找攻击路径") {
		t.Fatalf("定时任务的长回复没有先只显示开头：%q", tt.Texts())
	}
	if !tt.HasText("还有一段。") {
		t.Errorf("没有开头的回复也被折了：%q", tt.Texts())
	}
	cloudShot(t, tt, "chat-long-reply")
	mustClick(t, tt, "显示全部")
	tt.Frame()
	if !tt.HasText("读源码找攻击路径") {
		t.Fatalf("点了 Show all 没有显示全文：%q", tt.Texts())
	}
	mustClick(t, tt, "收起")
	tt.Frame()
	if tt.HasText("读源码找攻击路径") {
		t.Errorf("点了 Show less 没有折回去：%q", tt.Texts())
	}
}

// TestChatRepliesSayHowLongTheyTook: a reply says over itself how long its
// turn took; one from before the server sent it says nothing.
func TestChatRepliesSayHowLongTheyTook(t *testing.T) {
	api := &testAPI{history: heyaapi.HistoryPage{Oldest: 60, Watermark: 63, Events: []heyaapi.Event{
		{ID: 63, Kind: "out", Outlet: "app", Type: "reply", Text: "嘿，有什么要帮忙的？", Took: 11_000, CreatedAt: at(-1)},
		{ID: 62, Kind: "in", Outlet: "app", Via: "app", Text: "hi", CreatedAt: at(-2)},
		{ID: 61, Kind: "out", Outlet: "app", Type: "reply", Text: "早上好", CreatedAt: at(-3)},
		{ID: 60, Kind: "in", Outlet: "app", Via: "app", Text: "早", CreatedAt: at(-4)},
	}}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	tt := h.chat(t)
	mustLabel(t, tt, "嘿，有什么要帮忙的？")
	mustLabel(t, tt, "用时 11 秒")
	shown := 0
	for _, text := range tt.Texts() {
		if strings.HasPrefix(text, "用时 ") {
			shown++
		}
	}
	if shown != 1 {
		t.Errorf("用时该只出现在带 took 的那条回复上，出现了 %d 次：%q", shown, tt.Texts())
	}
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		saveShot(t, tt, filepath.Join(dir, "chat-turn-times.png"))
	}
}
