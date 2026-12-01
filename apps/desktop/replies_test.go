package main

import (
	"context"
	"reflect"
	"strings"
	"testing"
	"time"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
)

// TestReplyChoices: the replies heya and the tasks write for the owner, as
// they write them, are offered; what someone said, what was said before, a
// reply's shape and quoted or code text are not.
func TestReplyChoices(t *testing.T) {
	for _, c := range []struct {
		text string
		want []string
	}{
		{"可以上线了。\n\n你两分钟内能做的：回「上线」", []string{"上线"}},
		{"要拍板的有一件：回「只拦密钥」或「保持现状」。", []string{"只拦密钥", "保持现状"}},
		{"可以直接回：「同意，重启时重复记休眠这事另开一个小单修。」", []string{"同意，重启时重复记休眠这事另开一个小单修。"}},
		{"回『按推荐来』我就开始建表", []string{"按推荐来"}},
		{"确认就回「发」；只想先盯着，回「先盯着」", []string{"发", "先盯着"}},
		{"完全退出，再正常打开。打开后回「Chrome 重启了」", []string{"Chrome 重启了"}},
		{"你两分钟内能做的：在 #137 回「排复查」", []string{"排复查"}},
		{"请到 Main chat 回「改 9334 守护」", []string{"改 9334 守护"}},
		{"- **#83：** 回「**重发 #83**」", []string{"重发 #83"}},
		{"- 回「关 #95」\n- 也可以回「关 #95」", []string{"关 #95"}},
		{"回「一」或「二」、「三」/「四」或「五」", []string{"一", "二", "三", "四"}},
		{"回「改」，「改」指的是改人设", []string{"改"}},
		{"sample-social 返回「结果未知」", nil},
		{"已改回「mac-a 工作记录」", nil},
		{"老板还没回「#142 补发推文」", nil},
		{"#131 你已回「按你的建议做」", nil},
		{"你之前回「按推荐来」，所以这样做了", nil},
		{"不要回「好的」这种", nil},
		{"终端其实早就关了，Alex 回「找不到这个终端」", nil},
		{"#65 的 pane 我看过：老板 01:55 回「继续」", nil},
		{"拟的回复一条一个，写成「回「……」」", nil},
		{"> 回「引用里的」", nil},
		{"```\n回「代码里的」\n```\n回「代码外的」", []string{"代码外的"}},
		{"做完了，没有要你做的。", nil},
		{"- **还没发出去就断了**：回「没执行」（守卫不可用）。手机上什么都没发生", nil},
		{"判定途中连接断了，命令会明确回「没执行」，不再回「结果未知」。", nil},
		{"- **已经发出去才断**：仍回「结果未知」，照原规矩先读屏", nil},
		{"可以上线了：回「上线」就行", []string{"上线"}},
		{"你两分钟内能做的：回「推送 main」（按你的意思改）", []string{"推送 main"}},
		{"- **#84：** 回「重发」，我马上补", []string{"重发"}},
		{"回「上线」（推荐）", []string{"上线"}},
		{"我推荐让它来开，你回一句「它来开」就行，我转过去。", []string{"它来开"}},
		{"直接回个「好」", []string{"好"}},
		{"老板回一句「不行」就走了", nil},
		{"他回了一句「不行」", nil},
	} {
		if got := replyChoices(c.text); !reflect.DeepEqual(got, c.want) {
			t.Errorf("replyChoices(%q) = %q，想要 %q", c.text, got, c.want)
		}
	}
}

// TestReplyButtonsSendFromTheChat: heya's newest reply has a button for each
// reply it offers, which sends the words to heya as the box would and leaves
// what is in the box; an older one, before the owner spoke, has none, and
// none shows while heya works on a round.
func TestReplyButtonsSendFromTheChat(t *testing.T) {
	api := &testAPI{history: heyaapi.HistoryPage{Oldest: 1, Watermark: 3, Events: []heyaapi.Event{
		{ID: 3, Kind: "out", Outlet: "app", Type: "reply", Text: "部署好了。\n\n你两分钟内能做的：回「上线」或「再等等」", CreatedAt: at(-1)},
		{ID: 2, Kind: "in", Outlet: "app", Via: "app", Text: "部署好了吗", CreatedAt: at(-2)},
		{ID: 1, Kind: "out", Outlet: "app", Type: "reply", Text: "要先部署吗？回「先部署」", CreatedAt: at(-3)},
	}}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	tt := h.chat(t)
	mustLabel(t, tt, "上线")
	mustLabel(t, tt, "再等等")
	cloudShot(t, tt, "chat-reply-actions")
	if hasLabel(tt, "先部署") {
		t.Error("老板回过话之前的回复不该还有按钮")
	}

	h.a.state.HandleFrame(context.Background(), "progress", mustJSON(t, appstate.Progress{Phase: "working", StartedAt: at(-1)}))
	tt.Frame()
	if hasLabel(tt, "上线") {
		t.Error("heya 在忙的时候不该有回复按钮")
	}
	h.a.state.HandleFrame(context.Background(), "progress", mustJSON(t, appstate.Progress{Phase: "done", StartedAt: at(-2), EndedAt: at(-1)}))
	tt.Frame()

	h.a.chatDraft = "写了一半"
	tt.Frame()
	mustClick(t, tt, "上线")
	h.waitUntil(t, "发出去", func(appstate.Snapshot) bool {
		api.mu.Lock()
		defer api.mu.Unlock()
		return len(api.sendCalls) == 1
	})
	if call := api.sendCalls[0]; call.Text != "上线" || strings.HasPrefix(call.ID, "task-") || len(call.Attachments) != 0 {
		t.Fatalf("发错了：%+v", call)
	}
	if h.a.chatDraft != "写了一半" {
		t.Errorf("框里写了一半的话被动了：%q", h.a.chatDraft)
	}
	tt.Frame()
	if hasLabel(tt, "再等等") {
		t.Errorf("发出去以后按钮还在：%q", tt.Texts())
	}
}

// TestReplyButtonsSendToTheTask: in a task, the report and heya's word on it
// since anyone last spoke to the task have the buttons, which send to that
// task; none while it works or once closed, and none on an older report.
func TestReplyButtonsSendToTheTask(t *testing.T) {
	task := heyaapi.Task{ID: 7, Title: "整理本周提交", Status: "idle", CreatedAt: at(-30)}
	api := &testAPI{tasks: []heyaapi.Task{task}, task: heyaapi.TaskDetail{Task: task, Timeline: []heyaapi.TaskTimelineEntry{
		{Kind: "heya", At: at(-30), Text: "整理本周提交", ID: 1, Status: "answered"},
		{Kind: "report", At: at(-20), Text: "第一轮：回「旧的」"},
		{Kind: "owner", At: at(-15), Text: "再看看", ID: 2, Status: "answered"},
		{Kind: "report", At: at(-5), Text: "整理好了。直接回「按方案改」或「先不改」"},
		{Kind: "review", At: at(-4), Text: "核对过了。你两分钟内能做的：回「关 #7」"},
	}}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	tt := h.main(t)
	mustClick(t, tt, "整理本周提交")
	h.waitUntil(t, "读到任务详情", func(s appstate.Snapshot) bool { return s.Task != nil })
	tt.Frame()
	for _, label := range []string{"按方案改", "先不改", "关 #7"} {
		mustLabel(t, tt, label)
	}
	if hasLabel(tt, "旧的") {
		t.Error("老板回过话之前的回报不该还有按钮")
	}

	reload := func(status string, timeline ...heyaapi.TaskTimelineEntry) {
		t.Helper()
		api.mu.Lock()
		api.task.Task.Status = status
		api.task.Timeline = append(api.task.Timeline, timeline...)
		n := len(api.task.Timeline)
		api.mu.Unlock()
		h.a.openTask(7)
		h.waitUntil(t, "读到任务详情", func(s appstate.Snapshot) bool {
			return s.Task != nil && s.Task.Task.Status == status && len(s.Task.Timeline) == n
		})
		tt.Frame()
	}
	reload("running")
	if hasLabel(tt, "关 #7") {
		t.Error("任务在跑的时候不该有回复按钮")
	}
	reload("idle")
	mustClick(t, tt, "关 #7")
	h.waitUntil(t, "发出去", func(appstate.Snapshot) bool {
		api.mu.Lock()
		defer api.mu.Unlock()
		return len(api.sendCalls) == 1
	})
	if call := api.sendCalls[0]; call.Text != "关 #7" || !strings.HasPrefix(call.ID, "task-7:") {
		t.Fatalf("发错了：%+v", call)
	}
	reload("idle", heyaapi.TaskTimelineEntry{Kind: "owner", At: at(-1), Text: "关 #7", ID: 3, Status: "answered"})
	// 关  is still there once, in the owner's bubble.
	if hasLabel(tt, "按方案改") || countLabel(tt, "关 #7") != 1 {
		t.Errorf("发出去以后按钮还在：%q", tt.Texts())
	}
	reload("closed", heyaapi.TaskTimelineEntry{Kind: "review", At: at(0), Text: "关掉了。要重开就回「重开」"})
	if hasLabel(tt, "重开") {
		t.Error("关掉的任务不该有回复按钮")
	}
}

// TestHandoffButtonSendsToHeya: a report's 「交给 heya」 command  has a
// button under it that sends heya that report's ref; once sent it says so.
func TestHandoffButtonSendsToHeya(t *testing.T) {
	task := heyaapi.Task{ID: 7, Title: "领淘金币", Status: "idle", CreatedAt: at(-30)}
	command := "heya schedule cancel 3"
	api := &testAPI{tasks: []heyaapi.Task{task}, task: heyaapi.TaskDetail{Task: task, Timeline: []heyaapi.TaskTimelineEntry{
		{Kind: "heya", At: at(-30), Text: "领淘金币", ID: 1, Status: "answered"},
		{Kind: "report", At: at(-5), Ref: "report:r1", Handoff: command, Text: "要主会话取消。\n\n交给 heya：\n```\n" + command + "\n```"},
	}}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	tt := h.main(t)
	mustClick(t, tt, "领淘金币")
	h.waitUntil(t, "读到任务详情", func(s appstate.Snapshot) bool { return s.Task != nil })
	tt.Frame()
	if strings.Contains(strings.Join(tt.Texts(), "\n"), "交给 heya") {
		t.Fatal("交接提示不应显示内部称呼")
	}
	mustClick(t, tt, "交给 Heya")
	h.waitUntil(t, "发出去", func(appstate.Snapshot) bool {
		api.mu.Lock()
		defer api.mu.Unlock()
		return len(api.handoffCalls) == 1
	})
	if call := api.handoffCalls[0]; call.Task != 7 || call.Ref != "report:r1" || call.Text != command {
		t.Fatalf("发错了：%+v", call)
	}
	if len(api.sendCalls) != 0 {
		t.Fatalf("不该当成普通的话发：%+v", api.sendCalls)
	}
	deadline := time.Now().Add(2 * time.Second)
	for !hasLabel(tt, "Heya 已收到，等待处理") && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
		tt.Frame()
	}
	if hasLabel(tt, "交给 Heya") || !hasLabel(tt, "Heya 已收到，等待处理") {
		t.Errorf("发出去以后按钮还在：%q", tt.Texts())
	}
}

func TestHandoffDisplayKeepsCommands(t *testing.T) {
	text := "说明\n\n**交给 heya：**\n```sh\nheya task close 7\n交给 heya：\n```\n"
	want := "说明\n\n**交给 Heya：**\n```sh\nheya task close 7\n交给 heya：\n```\n"
	if got := handoffDisplayText(text); got != want {
		t.Fatalf("显示内容不对：%q", got)
	}
}

func TestTaskAttentionReplyKeepsReportReference(t *testing.T) {
	const ref = "report:attention-report"
	task := heyaapi.Task{ID: 7, Title: "确认发布", Status: "idle", Column: "you", ColumnReason: "decide",
		Activity: &heyaapi.TaskActivity{Kind: "you", Why: "是否发布？", Who: &heyaapi.TaskActivityWho{ID: 7, Title: "确认发布"},
			Actions: []heyaapi.TaskActivityAction{{ID: "reply-item", Label: "回复", Method: "client", Path: "/api/tasks/7", MessageID: ref}}}}
	h := newTestApp(t, &testAPI{tasks: []heyaapi.Task{task}, task: heyaapi.TaskDetail{Task: task}}, true)
	h.waitReady(t)
	tt := h.main(t)
	mustClick(t, tt, "确认发布")
	h.waitUntil(t, "读到任务详情", func(s appstate.Snapshot) bool { return s.Task != nil })
	tt.Frame()
	mustClick(t, tt, "回复")
	if got := h.a.taskReplying[task.ID]; got == nil || got.Ref != ref || got.Kind != "report" {
		t.Fatalf("回复草稿应保留回报引用：%+v", got)
	}
}
