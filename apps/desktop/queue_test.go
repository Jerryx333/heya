package main

import (
	"context"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
)

// queueTaskAPI is task  at work, with two of the owner's words and one of
// heya's waiting behind it.
func queueTaskAPI() *testAPI {
	task := heyaapi.Task{ID: 7, Title: "整理本周提交", Status: "running", CreatedAt: at(-30), Dir: "/tmp/report"}
	return &testAPI{tasks: []heyaapi.Task{task}, task: heyaapi.TaskDetail{Task: task}}
}

func queueFrame(paused bool) heyaapi.Queue {
	return heyaapi.Queue{Main: heyaapi.QueueView{Items: []heyaapi.QueueItem{}}, Tasks: map[string]heyaapi.QueueView{"7": {Paused: paused, Items: []heyaapi.QueueItem{
		{ID: 41, From: "owner", Outlet: "app", ClientID: "c1", Text: "顺便看下日志"},
		{ID: 42, From: "owner", Outlet: "app", Text: "带图的", Attachments: []string{"a1"}},
		{ID: 43, From: "heya", Outlet: "app", Text: "heya 的补充"},
	}}}}
}

func openQueuedTask(t *testing.T, api *testAPI, paused bool) (*testApp, *ui.Tester) {
	t.Helper()
	h := newTestApp(t, api, true)
	h.waitReady(t)
	tt := h.main(t)
	h.a.state.HandleFrame(context.Background(), "queue", mustJSON(t, queueFrame(paused)))
	mustClick(t, tt, "整理本周提交")
	h.waitUntil(t, "读到任务详情", func(s appstate.Snapshot) bool { return s.Task != nil })
	tt.Frame()
	return h, tt
}

// TestQueueBarListsWhatWaits: the owner's words have Send now, Edit and
// Delete, attachments or not; heya's only shows.
func TestQueueBarListsWhatWaits(t *testing.T) {
	h, tt := openQueuedTask(t, queueTaskAPI(), false)
	for _, text := range []string{"排队中 · 3", "顺便看下日志", "带图的", "1 个附件", "heya 的补充", "Heya"} {
		mustLabel(t, tt, text)
	}
	if tt.HasText("已暂停 · 3") {
		t.Error("没按 ■ 不该标 Paused")
	}
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		saveShot(t, tt, filepath.Join(dir, "task-queue-light.png"))
		tt.SetDark(true)
		saveShot(t, tt, filepath.Join(dir, "task-queue-dark.png"))
		tt.SetDark(false)
	}
	mustClick(t, tt, "立即发送")
	h.waitUntil(t, "Send now 发出去", func(appstate.Snapshot) bool {
		h.api.mu.Lock()
		defer h.api.mu.Unlock()
		return len(h.api.sentNow) == 1
	})
	if !reflect.DeepEqual(h.api.sentNow, []int64{41}) {
		t.Fatalf("Send now 发错了：%v", h.api.sentNow)
	}
}

// TestQueueEditPutsTheWordsBack: Edit takes the message back into an empty
// box; with words in the box it asks to send or clear it first.
func TestQueueEditPutsTheWordsBack(t *testing.T) {
	api := queueTaskAPI()
	api.withdrawn = heyaapi.Withdrawn{Text: "顺便看下日志，全文"}
	h, tt := openQueuedTask(t, api, false)
	*h.a.taskDrafts[7] = "写了一半"
	tt.Frame()
	mustClick(t, tt, "编辑")
	tt.Frame()
	mustLabel(t, tt, "先发送或清空输入框")
	if len(api.withdraws) != 0 || *h.a.taskDrafts[7] != "写了一半" {
		t.Fatalf("框里有字时撤回了，或覆盖了草稿：%v / %q", api.withdraws, *h.a.taskDrafts[7])
	}
	*h.a.taskDrafts[7] = ""
	tt.Frame()
	mustClick(t, tt, "编辑")
	h.waitUntil(t, "撤回的字回到输入框", func(appstate.Snapshot) bool {
		return *h.a.taskDrafts[7] == "顺便看下日志，全文"
	})
	if !reflect.DeepEqual(api.withdraws, []int64{41}) {
		t.Fatalf("撤错了：%v", api.withdraws)
	}
}

// TestQueueDeleteAndPaused: Delete takes the message back without the box;
// after ■ the bar says Paused and the task's button is Send, not ■.
func TestQueueDeleteAndPaused(t *testing.T) {
	api := queueTaskAPI()
	h, tt := openQueuedTask(t, api, true)
	mustLabel(t, tt, "已暂停 · 3")
	if _, ok := tt.Find("打断"); ok {
		t.Error("暂停的任务不该再显示 ■")
	}
	mustClick(t, tt, "删除")
	h.waitUntil(t, "删掉", func(appstate.Snapshot) bool {
		api.mu.Lock()
		defer api.mu.Unlock()
		return len(api.withdraws) == 1
	})
	if *h.a.taskDrafts[7] != "" {
		t.Fatalf("Delete 不该把字放回输入框：%q", *h.a.taskDrafts[7])
	}
}

// TestTaskStopOnlyInterrupts: ■ on a task at work calls interrupt, never
// stop or close.
func TestTaskStopOnlyInterrupts(t *testing.T) {
	api := queueTaskAPI()
	h := newTestApp(t, api, true)
	h.waitReady(t)
	tt := h.main(t)
	mustClick(t, tt, "整理本周提交")
	h.waitUntil(t, "读到任务详情", func(s appstate.Snapshot) bool { return s.Task != nil })
	tt.Frame()
	mustClick(t, tt, "打断")
	h.waitUntil(t, "打断", func(appstate.Snapshot) bool {
		api.mu.Lock()
		defer api.mu.Unlock()
		return len(api.interrupts) == 1
	})
	if !reflect.DeepEqual(api.interrupts, []int64{7}) {
		t.Fatalf("打断错了：%v", api.interrupts)
	}
}

// TestWithdrawnBubbleLeavesTheChat: a withdrawn event drops its in event.
func TestWithdrawnBubbleLeavesTheChat(t *testing.T) {
	h := newTestApp(t, &testAPI{}, true)
	h.waitReady(t)
	h.a.state.HandleEvent(heyaapi.StreamEvent{Event: heyaapi.Event{ID: 5, Kind: "in", Outlet: "app", Text: "排着的那句", Via: "app"}})
	h.a.state.HandleEvent(heyaapi.StreamEvent{Event: heyaapi.Event{ID: 6, Kind: "in", Outlet: "app", Text: "留着的那句", Via: "app"}})
	rows := h.a.chatRows(h.a.state.Snapshot())
	if len(rows) == 0 {
		t.Fatal("聊天没有内容")
	}
	h.a.state.HandleEvent(heyaapi.StreamEvent{Event: heyaapi.Event{ID: 7, Kind: "withdrawn", Outlet: "app", EventID: 5}})
	var texts []string
	for _, row := range h.a.chatRows(h.a.state.Snapshot()) {
		if row.kind == chatOwner {
			texts = append(texts, row.event.Text)
		}
	}
	if !reflect.DeepEqual(texts, []string{"留着的那句"}) {
		t.Fatalf("撤回的气泡还在，或别的气泡没了：%q", texts)
	}
}

// TestAskProgressSendsTheQuestion: the main chat's empty box and a task's
// offer How's it going?, Continue and 中文回答, which send 怎么样了, 继续 and
// 用中文回答 there; with
// words in the box they are not there, and no box shows the old key hint.
func TestAskProgressSendsTheQuestion(t *testing.T) {
	task := heyaapi.Task{ID: 7, Title: "整理本周提交", Status: "idle", CreatedAt: at(-30)}
	api := &testAPI{tasks: []heyaapi.Task{task}, task: heyaapi.TaskDetail{Task: task}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	sent := func(n int) messageCall {
		h.waitUntil(t, "发出去", func(appstate.Snapshot) bool {
			api.mu.Lock()
			defer api.mu.Unlock()
			return len(api.sendCalls) == n
		})
		api.mu.Lock()
		defer api.mu.Unlock()
		return api.sendCalls[n-1]
	}

	tt := h.chat(t)
	if tt.HasText("new line") {
		t.Fatalf("主聊天框还有按键提示：%q", tt.Texts())
	}
	h.a.chatDraft = "写了一半"
	tt.Frame()
	if hasLabel(tt, "怎么样了") || hasLabel(tt, "继续") {
		t.Fatal("框里有字时不该有 How's it going? / Continue")
	}
	h.a.chatDraft = ""
	tt.Frame()
	if !hasLabel(tt, "怎么样了") {
		t.Fatal("中文界面应显示中文快捷按钮")
	}
	mustClick(t, tt, "怎么样了")
	if call := sent(1); call.Text != "怎么样了" || strings.HasPrefix(call.ID, "task-") {
		t.Fatalf("主聊天发错了：%+v", call)
	}
	h.a.chatDraft = ""
	tt.Frame()
	mustClick(t, tt, "继续")
	if call := sent(2); call.Text != "继续" || strings.HasPrefix(call.ID, "task-") {
		t.Fatalf("主聊天发错了：%+v", call)
	}

	tt = h.main(t)
	mustClick(t, tt, "整理本周提交")
	h.waitUntil(t, "读到任务详情", func(s appstate.Snapshot) bool { return s.Task != nil })
	tt.Frame()
	if tt.HasText("new line") {
		t.Fatalf("任务框还有按键提示：%q", tt.Texts())
	}
	mustClick(t, tt, "怎么样了")
	if call := sent(3); call.Text != "怎么样了" || !strings.HasPrefix(call.ID, "task-7:") {
		t.Fatalf("任务发错了：%+v", call)
	}
	tt.Frame()
	mustClick(t, tt, "继续")
	if call := sent(4); call.Text != "继续" || !strings.HasPrefix(call.ID, "task-7:") {
		t.Fatalf("任务发错了：%+v", call)
	}
	tt.Frame()
	mustClick(t, tt, "中文回答")
	if call := sent(5); call.Text != "用中文回答" || !strings.HasPrefix(call.ID, "task-7:") {
		t.Fatalf("中文回答发错了：%+v", call)
	}
}

// TestDoAsSuggestedSendsTheReply: once a task has reported, an empty box
// offers Do as suggested, which sends 按你的建议做 to that task; with words in
// the box, or before any report, it is not there.
func TestDoAsSuggestedSendsTheReply(t *testing.T) {
	task := heyaapi.Task{ID: 7, Title: "整理本周提交", Status: "idle", CreatedAt: at(-30)}
	api := &testAPI{tasks: []heyaapi.Task{task}, task: heyaapi.TaskDetail{Task: task}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	tt := h.main(t)
	mustClick(t, tt, "整理本周提交")
	h.waitUntil(t, "读到任务详情", func(s appstate.Snapshot) bool { return s.Task != nil })
	tt.Frame()
	if hasLabel(tt, "按建议做") {
		t.Fatal("还没回报，不该有 Do as suggested")
	}

	api.mu.Lock()
	// Nothing to decide in it: with something to decide, the button under the report offers it instead.
	api.task.Timeline = []heyaapi.TaskTimelineEntry{{Kind: "report", At: at(-1), Text: "改好了，测试都过。"}}
	api.mu.Unlock()
	h.a.openTask(7)
	h.waitUntil(t, "读到回报", func(s appstate.Snapshot) bool { return s.Task != nil && len(s.Task.Timeline) == 1 })
	tt.Frame()
	*h.a.taskDrafts[7] = "写了一半"
	tt.Frame()
	if hasLabel(tt, "按建议做") {
		t.Fatal("框里有字时不该有 Do as suggested")
	}
	*h.a.taskDrafts[7] = ""
	tt.Frame()
	mustClick(t, tt, "按建议做")
	h.waitUntil(t, "发出去", func(appstate.Snapshot) bool {
		api.mu.Lock()
		defer api.mu.Unlock()
		return len(api.sendCalls) == 1
	})
	if call := api.sendCalls[0]; call.Text != "按你的建议做" || !strings.HasPrefix(call.ID, "task-7:") {
		t.Fatalf("发错了：%+v", call)
	}
}

// TestTimelineShowsWhatWentIn: what still waits in the queue bar is not also
// in the timeline as if it had gone in; what the turn works on says so, what
// was cut short says that, and one that goes in is on the timeline at once
//.
func TestTimelineShowsWhatWentIn(t *testing.T) {
	api := queueTaskAPI()
	api.task.Timeline = []heyaapi.TaskTimelineEntry{
		{Kind: "heya", At: at(-30), Text: "最初说明", ID: 30, Status: "answered"},
		{Kind: "owner", At: at(-25), Text: "先查 A", ID: 31, Status: "interrupted"},
		{Kind: "report", At: at(-20), Text: "第一轮回报"},
		{Kind: "owner", At: at(-10), Text: "再看提交", ID: 40, Status: "sent"},
		{Kind: "owner", At: at(-5), Text: "顺便看下日志", ID: 41, Status: "queued"},
		{Kind: "heya", At: at(-4), Text: "heya 的补充", ID: 43, Status: "queued"},
		// Queued but not in the bar (the first words, waiting for a seat).
		{Kind: "heya", At: at(-3), Text: "等座位的说明", ID: 44, Status: "queued"},
	}
	h, tt := openQueuedTask(t, api, false)
	mustLabel(t, tt, "已中断")
	mustLabel(t, tt, "这一轮结束后发送")
	for text, want := range map[string]int{"顺便看下日志": 1, "heya 的补充": 1, "排队中": 1, "正在处理": 1, "最初说明": 1} {
		if got := countLabel(tt, text); got != want {
			t.Errorf("「%s」该出现 %d 次，出现了 %d 次：%q", text, want, got, tt.Texts())
		}
	}
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		saveShot(t, tt, filepath.Join(dir, "task-timeline-state.png"))
	}
	// 41 goes in: the queue frame drops it, and the timeline is read again.
	api.mu.Lock()
	api.task.Timeline[4].Status = "sent"
	api.mu.Unlock()
	frame := queueFrame(false)
	view := frame.Tasks["7"]
	view.Items = view.Items[1:]
	frame.Tasks["7"] = view
	h.a.state.HandleFrame(context.Background(), "queue", mustJSON(t, frame))
	h.waitUntil(t, "送进去的那条上了时间线", func(s appstate.Snapshot) bool {
		return s.Task != nil && s.Task.Timeline[4].Status == "sent"
	})
	tt.Frame()
	if got := countLabel(tt, "正在处理"); got != 2 {
		t.Errorf("送进去后该有两条 Working on this，有 %d 条：%q", got, tt.Texts())
	}
	if got := countLabel(tt, "顺便看下日志"); got != 1 {
		t.Errorf("送进去的那条该只在时间线出现一次，出现了 %d 次", got)
	}
}

func countLabel(tt *ui.Tester, label string) int {
	n := 0
	for _, text := range tt.Texts() {
		if text == label {
			n++
		}
	}
	return n
}

// TestTaskModelChipSwitches: the model in the task's box opens the
// seats that can lead and the tiers; picking a seat keeps the task's tier,
// picking a tier keeps its seat.
func TestTaskModelChipSwitches(t *testing.T) {
	seat, effort := "claude-work", "max"
	task := heyaapi.Task{ID: 7, Title: "整理本周提交", Status: "idle", CreatedAt: at(-30), Dir: "/tmp/report", Seat: &seat, Effort: &effort}
	api := &testAPI{tasks: []heyaapi.Task{task}, task: heyaapi.TaskDetail{Task: task}, seats: heyaapi.SeatsResponse{Seats: []heyaapi.Seat{
		{Name: "claude-work", Label: "干活", Adapter: "claude", CanLead: true},
		{Name: "codex-review", Label: "审稿", Adapter: "codex", CanLead: true},
	}}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	tt := h.main(t)
	h.a.state.RefreshSeats(h.a.context())
	h.waitUntil(t, "读到座位", func(s appstate.Snapshot) bool { return len(s.Seats) == 2 })
	mustClick(t, tt, "整理本周提交")
	h.waitUntil(t, "读到任务详情", func(s appstate.Snapshot) bool { return s.Task != nil })
	tt.Frame()
	// Maker → model: a seat with no models of its own to list is one
	// model, its own, which takes no tier: it goes on the seat's.
	mustClick(t, tt, "干活 · 最高")
	tt.Frame()
	mustLabel(t, tt, "全部")
	// A task's menu groups by Agent · provider.
	mustClick(t, tt, "Codex")
	tt.Frame()
	mustClick(t, tt, "审稿")
	h.waitUntil(t, "换座位", func(appstate.Snapshot) bool {
		api.mu.Lock()
		defer api.mu.Unlock()
		return len(api.seatSwitches) == 1
	})
	api.mu.Lock()
	defer api.mu.Unlock()
	if want := []string{"7 codex-review "}; !reflect.DeepEqual(api.seatSwitches, want) {
		t.Fatalf("换错了：%v", api.seatSwitches)
	}
}

// TestQueueWordsSayWhatItWaitsOn: the bar says what the daemon's waiting
// says, the iPhone's words; an older daemon's is the turn.
func TestQueueWordsSayWhatItWaitsOn(t *testing.T) {
	items := make([]heyaapi.QueueItem, 2)
	for _, c := range []struct {
		view        heyaapi.QueueView
		task        bool
		title, hint string
	}{
		{heyaapi.QueueView{Waiting: "waking", Items: items}, true, "发送中 · 2", "正在叫醒任务"},
		{heyaapi.QueueView{Waiting: "waking", Items: items}, false, "发送中 · 2", "马上发送"},
		{heyaapi.QueueView{Waiting: "step", Items: items}, true, "排队中 · 2", "做完这一步就发送"},
		{heyaapi.QueueView{Waiting: "turn", Items: items}, false, "排队中 · 2", "这一轮结束后发送"},
		{heyaapi.QueueView{Paused: true, Waiting: "paused", Items: items}, true, "已暂停 · 2", "还没发送"},
		{heyaapi.QueueView{Items: items}, true, "排队中 · 2", "这一轮结束后发送"},
	} {
		if title, hint := queueWords(c.view, c.task); title != c.title || hint != c.hint {
			t.Errorf("%+v task=%v: got %q / %q, want %q / %q", c.view.Waiting, c.task, title, hint, c.title, c.hint)
		}
	}
	h, tt := openQueuedTask(t, queueTaskAPI(), false)
	frame := queueFrame(false)
	view := frame.Tasks["7"]
	view.Waiting = "waking"
	frame.Tasks["7"] = view
	h.a.state.HandleFrame(context.Background(), "queue", mustJSON(t, frame))
	tt.Frame()
	mustLabel(t, tt, "发送中 · 3")
	mustLabel(t, tt, "正在叫醒任务")
	showLanguage(t, tt, "en")
	mustLabel(t, tt, "Sending · 3")
	mustLabel(t, tt, "waking the task up")
}

// TestTypingWakesTheTask: words in a task's box ask once to wake it,
// not again within the minute; an empty box asks nothing.
func TestTypingWakesTheTask(t *testing.T) {
	h, tt := openQueuedTask(t, queueTaskAPI(), false)
	tt.Frame()
	h.api.mu.Lock()
	none := len(h.api.warms)
	h.api.mu.Unlock()
	if none != 0 {
		t.Fatalf("空框不该叫醒：%v", h.api.warms)
	}
	*h.a.taskDrafts[7] = "我想"
	tt.Frame()
	*h.a.taskDrafts[7] = "我想再改一下"
	tt.Frame()
	h.waitUntil(t, "叫醒请求发出", func(appstate.Snapshot) bool {
		h.api.mu.Lock()
		defer h.api.mu.Unlock()
		return len(h.api.warms) == 1
	})
	h.api.mu.Lock()
	defer h.api.mu.Unlock()
	if !reflect.DeepEqual(h.api.warms, []int64{7}) {
		t.Fatalf("一分钟内只叫一次：%v", h.api.warms)
	}
}

// TestTaskModelChipPicksModel: a
// running task's model menu lists the models of its seat's tool, as New task
// and the iPhone do; picking one keeps the seat and sends the model, a tier
// stays on the task's model, and another seat is under 「换 AI」.
func TestTaskModelChipPicksModel(t *testing.T) {
	str := func(s string) *string { return &s }
	tiers := []string{"low", "medium", "high", "xhigh", "max"}
	seat, effort, model := "claude-opus", "medium", "claude-opus-5-5"
	task := heyaapi.Task{ID: 9, Title: "换个模型做", Status: "idle", CreatedAt: at(-30), Dir: "/tmp/report", Seat: &seat, Model: &model, Effort: &effort}
	api := &testAPI{tasks: []heyaapi.Task{task}, task: heyaapi.TaskDetail{Task: task}, seats: heyaapi.SeatsResponse{
		Seats: []heyaapi.Seat{
			{Name: "claude-opus", Label: "Opus 5.5", Adapter: "claude", Model: str("claude-opus-5-5"), Effort: str("medium"), CanLead: true},
			{Name: "codex", Label: "Codex · GPT-6-Astra", Adapter: "codex", Model: str("gpt-6-astra"), Effort: str("high"), CanLead: true},
		},
		Models: heyaapi.SeatModels{
			Claude: []heyaapi.ModelOption{{ID: "claude-opus-5-5", Label: "Opus 5.5", Efforts: tiers}, {ID: "claude-fable-5-2", Label: "Fable 5.2", Efforts: []string{"low", "high"}}},
		},
	}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	tt := h.main(t)
	h.a.state.RefreshSeats(h.a.context())
	h.waitUntil(t, "读到座位", func(s appstate.Snapshot) bool { return len(s.Seats) == 2 && len(s.SeatModels.Claude) > 0 })
	mustClick(t, tt, "换个模型做")
	h.waitUntil(t, "读到任务详情", func(s appstate.Snapshot) bool { return s.Task != nil })
	tt.Frame()
	switches := func(n int) {
		h.waitUntil(t, "切换", func(appstate.Snapshot) bool {
			api.mu.Lock()
			defer api.mu.Unlock()
			return len(api.seatSwitches) == n
		})
	}
	// reopen closes the menu and opens it again on what the task is on (the
	// fake heya does not move the task).
	reopen := func() {
		tt.Frame()
		h.a.taskModelMenu = false
		tt.Frame()
		mustClick(t, tt, "Opus 5.5 · 中")
		tt.Frame()
	}
	mustClick(t, tt, "Opus 5.5 · 中")
	tt.Frame()
	for _, label := range []string{"全部", "思考深度", "Claude", "Codex", "Opus 5.5", "Fable 5.2"} {
		mustLabel(t, tt, label)
	}
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		saveShot(t, tt, filepath.Join(dir, "task-model-menu.png"))
	}
	mustClick(t, tt, "Fable 5.2")
	switches(1)
	tt.Frame()
	if !h.a.taskModelMenu {
		t.Error("选了模型该留着菜单选强度")
	}
	reopen()
	mustClick(t, tt, "高")
	switches(2)
	reopen()
	mustClick(t, tt, "Codex")
	tt.Frame()
	mustClick(t, tt, "GPT-6-Astra")
	switches(3)
	api.mu.Lock()
	defer api.mu.Unlock()
	// Fable takes no medium: the tier falls to its lowest, as New task's; a
	// tier alone names no model; Codex takes no tier list here, so its own.
	if want := []string{"9 claude-opus low claude-fable-5-2", "9 claude-opus high", "9 codex medium gpt-6-astra"}; !reflect.DeepEqual(api.seatSwitches, want) {
		t.Fatalf("换错了：%v", api.seatSwitches)
	}
}

// TestLockedTaskSwitchesOnlyToItsMakers (codex-sol 评审): a locked task's
// menu lists its makers' seats only, just its own before heya says which; a new
// model keeps the task's tier, else the seat's, else the model's lowest.
func TestLockedTaskSwitchesOnlyToItsMakers(t *testing.T) {
	lead := []heyaapi.Seat{{Name: "claude-opus"}, {Name: "claude-low"}, {Name: "codex"}}
	names := func(seats []heyaapi.Seat) (out []string) {
		for _, s := range seats {
			out = append(out, s.Name)
		}
		return out
	}
	lock := heyaapi.TaskLock{Makers: []string{"anthropic"}}
	options := &heyaapi.TaskLockOptions{Makers: []heyaapi.TaskLockChoice{
		{Maker: "anthropic", Lead: []string{"claude-opus", "claude-low"}}, {Maker: "openai", Lead: []string{"codex"}}}}
	if got := names(lockedLead(lead, lock, options, "claude-opus")); !reflect.DeepEqual(got, []string{"claude-opus", "claude-low"}) {
		t.Fatal("锁外座位还在：", got)
	}
	if got := names(lockedLead(lead, lock, nil, "claude-opus")); !reflect.DeepEqual(got, []string{"claude-opus"}) {
		t.Fatal("锁的厂商没读到时只该留当前座位：", got)
	}
}

// TestTaskOnAnUnlistedSeatPicksModel (codex-sol 评审): under an Agent
// catalog a task carries its full model-and-tier name, which heya does not list
// to lead from (one row per account); its menu still offers its account's
// models and tiers, and the account's row under 「换 Agent」.
func TestTaskOnAnUnlistedSeatPicksModel(t *testing.T) {
	str := func(s string) *string { return &s }
	tiers := []string{"low", "medium", "high", "xhigh", "max"}
	seat, effort, model := "claude-code/sub:claude-opus-5-5@high", "high", "claude-opus-5-5"
	task := heyaapi.Task{ID: 9, Title: "名录里的任务", Status: "idle", CreatedAt: at(-30), Dir: "/tmp/report", Seat: &seat, Model: &model, Effort: &effort}
	options := []heyaapi.ModelOption{{ID: "claude-opus-5-5", Label: "Opus 5.5", Efforts: tiers}, {ID: "claude-fable-5-2", Label: "Fable 5.2", Efforts: []string{"low", "high"}}}
	api := &testAPI{tasks: []heyaapi.Task{task}, task: heyaapi.TaskDetail{Task: task}, seats: heyaapi.SeatsResponse{
		Seats: []heyaapi.Seat{
			{Name: "claude-code/sub:claude-opus-5-5@medium", Label: "Claude Code · Sub · Opus 5.5", Adapter: "claude", Model: str("claude-opus-5-5"), Effort: str("medium"), CanLead: true},
			{Name: seat, Label: "Claude Code · Sub · Opus 5.5", Adapter: "claude", Model: str("claude-opus-5-5"), Effort: str("high")},
			{Name: "codex/gpt:gpt-6-astra@high", Label: "Codex · GPT · GPT-6-Astra", Adapter: "codex", Model: str("gpt-6-astra"), Effort: str("high"), CanLead: true},
		},
		Models: heyaapi.SeatModels{Claude: options, Seats: map[string][]heyaapi.ModelOption{seat: options, "claude-code/sub:claude-opus-5-5@medium": options}},
	}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	tt := h.main(t)
	h.a.state.RefreshSeats(h.a.context())
	h.waitUntil(t, "读到座位", func(s appstate.Snapshot) bool { return len(s.Seats) == 3 })
	mustClick(t, tt, "名录里的任务")
	h.waitUntil(t, "读到任务详情", func(s appstate.Snapshot) bool { return s.Task != nil })
	tt.Frame()
	switches := func(n int) {
		h.waitUntil(t, "切换", func(appstate.Snapshot) bool {
			api.mu.Lock()
			defer api.mu.Unlock()
			return len(api.seatSwitches) == n
		})
	}
	mustClick(t, tt, "Opus 5.5 · 高")
	tt.Frame()
	mustClick(t, tt, "Fable 5.2")
	switches(1)
	tt.Frame()
	h.a.taskModelMenu = false
	tt.Frame()
	mustClick(t, tt, "Opus 5.5 · 高")
	tt.Frame()
	mustClick(t, tt, "最高")
	switches(2)
	api.mu.Lock()
	defer api.mu.Unlock()
	if want := []string{"9 " + seat + " high claude-fable-5-2", "9 " + seat + " max"}; !reflect.DeepEqual(api.seatSwitches, want) {
		t.Fatalf("换错了：%v", api.seatSwitches)
	}
}
