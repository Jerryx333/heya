package main

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
)

// The main-window history entry stays at the lower left, outside the task scroll.
func TestFullRecordAtSidebarFoot(t *testing.T) {
	for _, size := range [][2]float32{{1280, 860}, {900, 600}} {
		t.Run(fmt.Sprintf("%gx%g", size[0], size[1]), func(t *testing.T) {
			api := &testAPI{}
			for i := int64(1); i <= 30; i++ {
				api.tasks = append(api.tasks, heyaapi.Task{ID: i, Title: fmt.Sprintf("示例任务 %d", i), Status: "running", CreatedAt: at(-30)})
			}
			h := newTestApp(t, api, true)
			h.waitReady(t)
			h.a.selectNew()
			if size[0] == 900 {
				h.a.navW = navWidthMin
			}
			tt := ui.NewTester(h.a.mainView, int(size[0]), int(size[1]))
			tt.Frame()
			before, ok := tt.Find("完整记录")
			if !ok || before.X >= h.a.navWidth() || before.Y < size[1]-65 || before.Y+before.H > size[1] {
				t.Fatalf("完整记录不在左下角：%+v，存在 %v", before, ok)
			}
			first, _ := tt.Find("示例任务 30")
			tt.Scroll(150, 350, 0, 2000)
			tt.Frame()
			if moved, visible := tt.Find("示例任务 30"); visible && moved == first {
				t.Fatal("任务列表未实际滚动")
			}
			after, ok := tt.Find("完整记录")
			if !ok || after != before {
				t.Fatalf("滚动后入口移动：%+v → %+v", before, after)
			}
			if dir := os.Getenv("HEYA_SHOT"); dir != "" {
				saveShot(t, tt, filepath.Join(dir, fmt.Sprintf("history-footer-%gx%g.png", size[0], size[1])))
			}
			mustClick(t, tt, "完整记录")
			tt.Frame()
			if h.a.sel != selChat || h.a.settingsOpen {
				t.Fatalf("入口未直接打开记录：selection=%q settings=%v", h.a.sel, h.a.settingsOpen)
			}
			mustLabel(t, tt, "添加文件")
		})
	}
}

// testHighlights is GET /api/highlights and its dismissals; err answers
// instead (an old heya's 404).
type testHighlights struct {
	data      heyaapi.Highlights
	err       error
	reads     int
	dismissed []string
}

func (f *testAPI) Highlights(context.Context) (heyaapi.Highlights, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.highlights.reads++
	return f.highlights.data, f.highlights.err
}

func (f *testAPI) DismissHighlight(_ context.Context, dismissed heyaapi.HighlightItem) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.highlights.dismissed = append(f.highlights.dismissed, dismissed.Key())
	alerts := f.highlights.data.Pending.Alerts[:0:0]
	for _, item := range f.highlights.data.Pending.Alerts {
		if item.Key() != dismissed.Key() {
			alerts = append(alerts, item)
		}
	}
	f.highlights.data.Pending.Alerts = alerts
	return nil
}

// openHighlights clicks 要事 in the left column and waits for the read.
func (h *testApp) openHighlights(t *testing.T) *ui.Tester {
	t.Helper()
	tt := ui.NewTester(h.a.mainView, 1120, 1600) // tall enough for all three sections
	mustClick(t, tt, "要事")
	h.waitUntil(t, "要事读完", func(s appstate.Snapshot) bool { return s.Highlights.Ready })
	tt.Frame()
	return tt
}

func highlightsSample() (heyaapi.Highlights, []heyaapi.PendingItem) {
	task := int64(70)
	approval := heyaapi.PendingItem{Target: "approval", ID: "ap-main", Outlet: "app", CreatedAt: at(-4), ExpiresAt: at(30), EventID: 813,
		Approval: &heyaapi.Approval{ID: "ap-main", Tool: "Bash", Summary: "执行：重启 example-mac-a 上的 sample-clipboard", Why: "剪贴板记录停了两小时"}}
	question := heyaapi.PendingItem{Target: "question", ID: "q-1", Index: intPtr(0), Outlet: "app", CreatedAt: at(-3), ExpiresAt: at(60), EventID: 814,
		Question: &heyaapi.Question{Kind: "ask", Item: heyaapi.QuestionItem{Question: "周报这周还发吗？", Options: []heyaapi.QuestionOption{{Label: "发"}, {Label: "这周不发"}}}}}
	taskCard := heyaapi.PendingItem{Target: "approval", ID: "ap-task", Outlet: "app", CreatedAt: at(-2), ExpiresAt: at(30), EventID: 815,
		Approval: &heyaapi.Approval{ID: "ap-task", Tool: "Bash", Summary: "执行：任务里的命令", Task: &task}}
	data := heyaapi.Highlights{
		Pending: heyaapi.HighlightsPending{
			Alerts: []heyaapi.HighlightItem{
				{EventID: 801, CreatedAt: at(-30), Line: "heya 卡在一个界面弹窗上，消息先排着。", Text: "heya 卡在一个界面弹窗上，消息先排着。\n\n弹窗写的是「要不要信任这个目录」，到 example-mac-a 上点一下就好。"},
				{EventID: 802, CreatedAt: at(-90), Line: "模型调用失败：额度用完，这一轮没回。", Text: "模型调用失败：额度用完，这一轮没回。"},
				{CreatedAt: at(-120), Title: "模拟交易 纸账户每日巡检", Line: "有问题：纸账户今天没有成交回报", Text: "有问题：纸账户今天没有成交回报", Task: 404, Ref: "report:task-report:404:3"},
			},
			Cards: []heyaapi.PendingItem{approval, question},
		},
		Digests: []heyaapi.HighlightItem{
			{EventID: 900, CreatedAt: at(-300), Title: "GitHub 精选", Line: "agent 周边工具还在扎堆，今天三个和你相关", Text: "**和你相关**\n\n- vercel-labs/agent-desktop：给 AI agent 用的电脑操控命令行\n- mksglu/context-mode：把工具输出挡在上下文之外"},
			{EventID: 901, CreatedAt: at(-200), Title: "安全漏洞速报", Line: "安全速报 2026-11-05：两条和你用的有关", Text: "安全速报 2026-11-05\n\n1. **OpenSSH 9.9p2** 修了一个远程漏洞，example-mac-a 上是 9.8，建议升级。\n2. Node 22 的 `undici` 有一个请求走私问题，heya 用的 26 不受影响。"},
			{CreatedAt: at(-150), Title: "每日邮箱报告", Line: "今天 3 封要回：房东、银行、学校", Text: "**今天 3 封要回**\n\n- 房东：问续租\n- 银行：卡快到期\n- 学校：家长会改期", Task: 383, Ref: "report:task-report:mail"},
			{EventID: 902, CreatedAt: at(-100), Line: "未收尾清单：3 件事还开着", Text: "- #350 iOS 搜索\n- #362 账号池\n- #371 GitHub 页"},
		},
		Records: []heyaapi.HighlightItem{
			{CreatedAt: at(-40), Title: "每天领淘金币", Line: "领到 30 金币", Text: "领到 30 金币。", Task: 384, Ref: "report:task-report:coins"},
			{EventID: 880, CreatedAt: at(-60), Title: "推特关注取关", Line: "本轮确认关注 4 人、取关 10 人，没有误取关的", Text: "本轮确认关注 4 人、取关 10 人。"},
			{EventID: 870, CreatedAt: at(-24 * 60), Title: "照片备份", Line: "备份了 213 张照片到 NAS，用时 4 分钟", Text: "备份了 213 张。"},
			{EventID: 860, CreatedAt: at(-2 * 24 * 60), Title: "记忆整理", Line: "今天记住了三条：老板改称呼、Heya 只做 Mac、勿扰常开", Text: "三条。"},
			{EventID: 850, CreatedAt: at(-3 * 24 * 60), Title: "工作记录复盘", Line: "两台 Mac 的工作记录都收到了", Text: "收到了。"},
			{EventID: 840, CreatedAt: at(-4 * 24 * 60), Title: "磁盘检查", Line: "example-mac-a 还剩 182 GB", Text: "182 GB。"},
		},
	}
	return data, []heyaapi.PendingItem{approval, question, taskCard}
}

// TestHighlightsPage: 要事 stands where Main chat was; its three sections
// show what heya sent, the cards no task owns answered in place (a task's
// stays in the task), and 知道了 takes an alert away.
func TestHighlightsPage(t *testing.T) {
	data, pending := highlightsSample()
	data.Pending.Live = []heyaapi.Alert{{Key: "claude-auth", Level: "error", Title: "Claude 掉登录了，heya 现在回不了话", Fix: "在 example-mac-a 上跑 claude login", Since: at(-5)}}
	api := &testAPI{highlights: testHighlights{data: data}, pending: pending,
		tasks: []heyaapi.Task{{ID: 70, Title: "部署", Status: "running", CreatedAt: at(-60)}}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	if order := h.a.navOrder(h.a.state.Snapshot()); order[1] != selHighlights {
		t.Fatalf("要事不在 New task 下面：%v", order)
	}
	tt := h.openHighlights(t)
	if hasLabel(tt, "Main chat") {
		t.Fatalf("侧栏还有 Main chat：%q", tt.Texts())
	}
	for _, label := range []string{"要事", "待处理", "出错", "在 example-mac-a 上跑 claude login", "今日简报", "记录", "heya 卡在一个界面弹窗上，消息先排着。", "模型调用失败：额度用完，这一轮没回。",
		"执行：重启 example-mac-a 上的 sample-clipboard", "周报这周还发吗？", "GitHub 精选", "安全漏洞速报", "简报", "未收尾清单：3 件事还开着",
		"推特关注取关", "本轮确认关注 4 人、取关 10 人，没有误取关的", "14:34", "14:04", "10/26", "10/25"} {
		mustLabel(t, tt, label)
	}
	// The task's card is in Needs you on the left, and only there.
	if countLabel(tt, "执行：任务里的命令") != 1 || tt.HasText("OpenSSH 9.9p2") || tt.HasText("弹窗写的是") || hasLabel(tt, "添加文件") {
		t.Fatalf("任务的卡、折起的全文或输入框出现在要事里：%q", tt.Texts())
	}
	// A digest opens to its whole text; an alert too.
	mustClick(t, tt, "安全漏洞速报")
	mustClick(t, tt, "heya 卡在一个界面弹窗上，消息先排着。")
	tt.Frame()
	if !tt.HasText("OpenSSH 9.9p2") || !tt.HasText("弹窗写的是「要不要信任这个目录」，到 example-mac-a 上点一下就好。") {
		t.Fatalf("点开没有全文：%q", tt.Texts())
	}
	// A scheduled job that ran in a task links to it; a record's link shows when it is open.
	// A task's scheduled run that flagged a problem  stands in 待处理 with its name and its task.
	mustLabel(t, tt, "模拟交易 纸账户每日巡检")
	if countLabel(tt, "在任务 #404") != 1 {
		t.Fatalf("任务告警的链接：%q", tt.Texts())
	}
	if countLabel(tt, "在任务 #383") != 1 || hasLabel(tt, "在任务 #384") {
		t.Fatalf("任务链接：%q", tt.Texts())
	}
	mustClick(t, tt, "每天领淘金币 领到 30 金币")
	tt.Frame()
	mustLabel(t, tt, "在任务 #384")
	mustClick(t, tt, "在任务 #383")
	if h.a.sel != taskSel(383) {
		t.Fatalf("在任务 #383 打开了 %q", h.a.sel)
	}
	h.a.selectHighlights()
	tt.Frame()
	// 知道了 on the first alert.
	mustClick(t, tt, "知道了")
	tt.Frame()
	if len(api.highlights.dismissed) != 1 || api.highlights.dismissed[0] != "event:801" || tt.HasText("heya 卡在一个界面弹窗上，消息先排着。") {
		t.Fatalf("知道了：%v %q", api.highlights.dismissed, tt.Texts())
	}
	// The approval is answered here and leaves.
	mustClick(t, tt, "批准")
	h.waitUntil(t, "批了", func(s appstate.Snapshot) bool {
		for _, card := range s.Pending {
			if card.ID == "ap-main" && card.Open() {
				return false
			}
		}
		return true
	})
	tt.Frame()
	if len(api.approveIDs) != 1 || api.approveIDs[0] != "ap-main" || tt.HasText("执行：重启 example-mac-a 上的 sample-clipboard") {
		t.Fatalf("审批：%v %q", api.approveIDs, tt.Texts())
	}
	// A card of Needs you that no task owns opens 要事.
	h.a.selectNew()
	for _, card := range openCards(h.a.state.Snapshot()) {
		if card.ID == "q-1" {
			h.a.selectCard(card)
		}
	}
	if h.a.sel != selHighlights {
		t.Fatalf("Needs you 里的提问打开了 %q", h.a.sel)
	}
}

// TestHighlightsReply: an open record or digest is answered: 回复 in
// its task while the task is on, in 完整记录 otherwise, and 开新任务 opens the
// new task form with it in the box.
func TestHighlightsReply(t *testing.T) {
	data, pending := highlightsSample()
	api := &testAPI{highlights: testHighlights{data: data}, pending: pending,
		tasks: []heyaapi.Task{{ID: 384, Title: "淘金币", Status: "idle", CreatedAt: at(-60)}, {ID: 383, Title: "邮箱", Status: "done", CreatedAt: at(-60)}}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	tt := h.openHighlights(t)
	if hasLabel(tt, "回复") || hasLabel(tt, "开新任务") {
		t.Fatalf("折着就有按钮：%q", tt.Texts())
	}
	// A record from the main session: 回复 goes to 完整记录, quoted.
	mustClick(t, tt, "推特关注取关 本轮确认关注 4 人、取关 10 人，没有误取关的")
	tt.Frame()
	mustClick(t, tt, "回复")
	if h.a.sel != selChat || !strings.HasPrefix(h.a.chatDraft, "> 要事页「推特关注取关」") || !strings.Contains(h.a.chatDraft, "> 本轮确认关注 4 人、取关 10 人。") {
		t.Fatalf("回复主会话的记录：%q %q", h.a.sel, h.a.chatDraft)
	}
	// 开新任务 puts it in the new task's box.
	h.a.selectHighlights()
	tt.Frame()
	mustClick(t, tt, "开新任务")
	if h.a.sel != selNew || !strings.HasPrefix(h.a.newDraft, "要事页「推特关注取关」") || !strings.HasSuffix(h.a.newDraft, "本轮确认关注 4 人、取关 10 人。\n\n") {
		t.Fatalf("开新任务：%q %q", h.a.sel, h.a.newDraft)
	}
	// A record from a task still on: 回复 answers that report in the task.
	h.a.newDraft = ""
	h.a.selectHighlights()
	tt.Frame()
	mustClick(t, tt, "推特关注取关 本轮确认关注 4 人、取关 10 人，没有误取关的")
	mustClick(t, tt, "每天领淘金币 领到 30 金币")
	tt.Frame()
	mustClick(t, tt, "回复")
	if reply := h.a.taskReplying[384]; h.a.sel != taskSel(384) || reply == nil || reply.Ref != "report:task-report:coins" || reply.Text != "领到 30 金币。" {
		t.Fatalf("回复任务里的记录：%q %+v", h.a.sel, reply)
	}
	// A digest from a closed task: 回复 goes to 完整记录.
	h.a.chatDraft = ""
	h.a.selectHighlights()
	tt.Frame()
	mustClick(t, tt, "每天领淘金币 领到 30 金币")
	mustClick(t, tt, "每日邮箱报告")
	tt.Frame()
	mustClick(t, tt, "回复")
	if h.a.sel != selChat || h.a.taskReplying[383] != nil || !strings.Contains(h.a.chatDraft, "> 要事页「每日邮箱报告」") {
		t.Fatalf("回复关了的任务的简报：%q %q", h.a.sel, h.a.chatDraft)
	}
}

// TestHighlightsEmpty: each section says it has nothing.
func TestHighlightsEmpty(t *testing.T) {
	h := newTestApp(t, &testAPI{}, true)
	h.waitReady(t)
	tt := h.openHighlights(t)
	for _, label := range []string{"没有要你处理的事", "今天还没有简报", "最近 7 天没有记录"} {
		mustLabel(t, tt, label)
	}
}

// TestFullRecordOutsideSettings: only the main window opens 完整记录,
// with its composer and no copy of a task's approval.
func TestFullRecordOutsideSettings(t *testing.T) {
	task := int64(70)
	api := &testAPI{
		tasks: []heyaapi.Task{{ID: 70, Title: "部署", Status: "running", CreatedAt: at(-60)}},
		history: heyaapi.HistoryPage{Oldest: 30, Watermark: 32, Events: []heyaapi.Event{
			{ID: 32, Kind: "out", Type: "approval", Text: "heya 等你批准", CreatedAt: at(-1), Approval: &heyaapi.Approval{ID: "ap-task", Tool: "Bash", Summary: "执行：任务里的命令", Task: &task}},
			{ID: 31, Kind: "out", Type: "approval", Text: "heya 等你批准", CreatedAt: at(-2), Approval: &heyaapi.Approval{ID: "ap-main", Tool: "Bash", Summary: "执行：主会话的命令"}},
			{ID: 30, Kind: "out", Type: "reply", Text: "聊天里的话", CreatedAt: at(-3)},
		}},
		pending: []heyaapi.PendingItem{
			{Target: "approval", ID: "ap-task", Outlet: "app", CreatedAt: at(-1), ExpiresAt: at(30), EventID: 32, Approval: &heyaapi.Approval{ID: "ap-task", Tool: "Bash", Summary: "执行：任务里的命令", Task: &task}},
			{Target: "approval", ID: "ap-main", Outlet: "app", CreatedAt: at(-2), ExpiresAt: at(30), EventID: 31, Approval: &heyaapi.Approval{ID: "ap-main", Tool: "Bash", Summary: "执行：主会话的命令"}},
		},
	}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.a.selectSettings()
	tt := h.settings(t)
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		saveShot(t, tt, filepath.Join(dir, "mac-settings-full-record.png"))
	}
	if hasLabel(tt, "完整记录") {
		t.Fatal("settings still has full record")
	}
	tt = h.main(t)
	mustClick(t, tt, "完整记录")
	tt.Frame()
	if h.a.sel != selChat {
		t.Fatalf("没打开完整记录：%q", h.a.sel)
	}
	tt.Frame()
	mustLabel(t, tt, "聊天里的话")
	mustLabel(t, tt, "执行：主会话的命令")
	mustLabel(t, tt, "添加文件")
	if countLabel(tt, "执行：任务里的命令") != 1 || tt.HasText("#70 等你批准") {
		t.Fatalf("完整记录里有任务审批的副本：%q", tt.Texts())
	}
	// The task's approval is still answered in the task and in Needs you.
	needs := 0
	for _, card := range openCards(h.a.state.Snapshot()) {
		if card.ID == "ap-task" {
			needs++
			h.a.selectCard(card)
		}
	}
	tt.Frame()
	if needs != 1 || h.a.sel != taskSel(70) || !tt.HasText("执行：任务里的命令") {
		t.Fatalf("任务的审批没处批：%d %q %q", needs, h.a.sel, tt.Texts())
	}
}

// TestHighlightsShots saves the page for the owner to look at, light and
// dark: HEYA_SHOT=<dir>. Off by default.
func TestHighlightsShots(t *testing.T) {
	dir := os.Getenv("HEYA_SHOT")
	if dir == "" {
		t.Skip("HEYA_SHOT not set")
	}
	data, pending := highlightsSample()
	data.Pending.Live = []heyaapi.Alert{}
	api := &testAPI{highlights: testHighlights{data: data}, pending: pending[:2]}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.a.highlights.Expand("digest", "event:901")
	h.a.highlights.Expand("digest", "report:task-report:mail")
	h.a.highlights.Expand("record", "event:880")
	for _, dark := range []bool{false, true} {
		h.a.selectHighlights()
		h.waitUntil(t, "要事读完", func(s appstate.Snapshot) bool { return s.Highlights.Ready })
		tt := ui.NewTester(h.a.mainView, 1280, 1500)
		name := "mac-highlights-light.png"
		if dark {
			tt.SetDark(true)
			name = "mac-highlights-dark.png"
		}
		tt.Frame()
		saveShot(t, tt, filepath.Join(dir, name))
	}
}

// openFullRecord uses the main window footer; Settings has no duplicate.
func openFullRecord(t *testing.T, h *testApp, tt *ui.Tester) {
	t.Helper()
	mustClick(t, tt, "完整记录")
	tt.Frame()
}

// TestHighlightsAlertReply: an open alert of 待处理 is answered like a digest
//: 回复 quotes it in 完整记录, where heya asked for the decision.
func TestHighlightsAlertReply(t *testing.T) {
	data, pending := highlightsSample()
	h := newTestApp(t, &testAPI{highlights: testHighlights{data: data}, pending: pending}, true)
	h.waitReady(t)
	tt := h.openHighlights(t)
	if hasLabel(tt, "回复") {
		t.Fatalf("折着就有回复：%q", tt.Texts())
	}
	mustClick(t, tt, "heya 卡在一个界面弹窗上，消息先排着。")
	tt.Frame()
	if countLabel(tt, "回复") != 1 || countLabel(tt, "开新任务") != 1 {
		t.Fatalf("点开的提醒没有回复和开新任务：%q", tt.Texts())
	}
	mustClick(t, tt, "回复")
	if h.a.sel != selChat || !strings.HasPrefix(h.a.chatDraft, "> 要事页「提醒」") || !strings.Contains(h.a.chatDraft, "到 example-mac-a 上点一下就好。") {
		t.Fatalf("回复提醒：%q %q", h.a.sel, h.a.chatDraft)
	}
}
