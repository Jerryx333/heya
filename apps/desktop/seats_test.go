package main

import (
	"context"
	"github.com/egoist/mygo/ui"
	"reflect"
	"strings"
	"testing"
	"time"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
)

func seatsAPI() *testAPI {
	errText, errAt := "503", at(-120)
	hour, day := at(60), at(24*60)
	return &testAPI{
		seats: heyaapi.SeatsResponse{
			Seats: []heyaapi.Seat{
				{Name: "claude-opus", Label: "Opus 5.5", Adapter: "claude", Cost: "paid", CanMain: true, CanLead: true},
				{Name: "codex", Label: "Codex · gpt-6.1-sol", Adapter: "codex", Cost: "paid", CanLead: true},
				{Name: "codex-sol", Label: "Codex 只读 · gpt-6.1-sol", Short: "Codex 只读", Adapter: "codex", Cost: "paid", CanLead: true},
				{Name: "qoder", Label: "Qoder", Adapter: "aiw", Cost: "free"},
				{Name: "doubao", Label: "豆包", Adapter: "aiw", Cost: "free"},
			},
			Roles: heyaapi.SeatRoles{Write: []string{"codex"}, Review: []string{"codex-sol", "qoder"}, Draft: []string{"qoder"}},
		},
		seatStatus: heyaapi.SeatStatusResponse{Seats: []heyaapi.SeatStatus{
			{Name: "claude-opus", State: "idle"},
			{Name: "codex", State: "working", Working: 1, Switchable: true},
			{Name: "codex-sol", State: "idle", Disabled: true, Switchable: true},
			{Name: "qoder", State: "error", Error: &errText, ErrorAt: &errAt, Switchable: true},
			{Name: "doubao", State: "idle", Switchable: true},
		}, Quota: []heyaapi.Quota{
			{Name: "claude", Windows: []heyaapi.QuotaWindow{{Window: "5h", Used: 16, ResetsAt: &hour}, {Window: "week", Used: 40, ResetsAt: &day}}},
			{Name: "codex", Windows: []heyaapi.QuotaWindow{{Window: "week", Used: 9}}},
		}},
	}
}

func TestRaccoonSeatListedAndSwitch(t *testing.T) {
	api := seatsAPI()
	seat := heyaapi.Seat{Name: "raccoon", Label: "浣熊 · DeepSeek V4.1 Flash", Short: "浣熊", Adapter: "aiw", Cost: "free"}
	api.seats.Seats = append(api.seats.Seats, seat)
	api.seatStatus.Seats = append(api.seatStatus.Seats, heyaapi.SeatStatus{Name: "raccoon", State: "idle", Switchable: true})
	fillAgentsFromLegacy(api)
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.a.state.RefreshAgents(context.Background())
	h.waitUntil(t, "浣熊座位", func(s appstate.Snapshot) bool {
		return len(s.Seats) == 6 && s.SeatStatus != nil && h.a.state.AgentsView().Page != nil
	})
	tt := h.settings(t)
	h.a.selectSettings()
	h.a.settingsTab = tabAIs
	h.a.aiManaging = true
	tt.Frame()
	tt.Frame()
	mustClick(t, tt, "看Agent") // 供应商 is the AI page's first segment now
	tt.Frame()
	if !tt.HasText(seat.Label) {
		t.Fatal("浣熊名称缺失")
	}
	scrollTo(tt, "开关 "+seat.Label)
	mustClick(t, tt, "开关 "+seat.Label)
	h.waitUntil(t, "停用浣熊", func(s appstate.Snapshot) bool { return !h.a.state.AgentsView().Busy })
	d := api.agentsData()
	d.mu.Lock()
	bodies := append([]heyaapi.AgentsChange(nil), d.bodies...)
	d.mu.Unlock()
	if len(bodies) != 1 || bodies[0].Pauses[0] != (heyaapi.AgentPause{Target: "agent:raccoon", Paused: true}) {
		t.Fatalf("错误的座位开关请求：%v", bodies)
	}
	// The catalog pause names the tool; like the old source switch it stops the
	// source, and ChangeAgents reads /api/seats/status again itself, so the seat
	// is off right away without this test refreshing the team.
	h.waitUntil(t, "座位关了", func(s appstate.Snapshot) bool { return len(offSeats(s.SeatStatus)) == 2 })
}

func TestAgentModelMenuHasNoModelSwap(t *testing.T) {
	api := seatsAPI()
	current := "qwen-one"
	api.seats.Seats[3].Model = &current
	api.seats.Models.Seats = map[string][]heyaapi.ModelOption{
		"qoder": {{ID: "qwen-one", Label: "Qwen One"}, {ID: "qwen-two", Label: "Qwen Two"}},
	}
	fillAgentsFromLegacy(api)
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.a.state.RefreshAgents(context.Background())
	h.waitUntil(t, "模型列表", func(s appstate.Snapshot) bool {
		return s.SeatStatus != nil && len(s.SeatModels.Seats) > 0 && h.a.state.AgentsView().Page != nil
	})
	tt := h.settings(t)
	h.a.selectSettings()
	h.a.settingsTab = tabAIs
	h.a.aiManaging = true
	tt.Frame()
	openAgentTool(t, h.a, tt, "Qoder")
	mustClick(t, tt, "Qoder 的模型操作")
	tt.Frame()
	// 换模型 is gone from the ⋯ menu (2026-11-23): no item, no model list.
	if hasLabel(tt, "换模型 Qoder") || tt.HasText("Qwen Two") {
		t.Fatalf("模型行菜单里不该再有换模型：%q", tt.Texts())
	}
	if got := api.switched(); len(got) != 0 {
		t.Fatalf("不该发换模型请求：%v", got)
	}
}

func (f *testAPI) switched() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]string(nil), f.switches...)
}

// Settings' Seats tab: aiw's dispatch switch and a switch per seat aiw lists; the
// main chat's seats are not on it.
func TestSeatsPageSwitchesDispatchAndSeats(t *testing.T) {
	api := seatsAPI()
	sub, free := "subscription", "free"
	// Labels that tell a tool's own switch from a model's: real sources are
	// named 「Codex」 and 「Codex · gpt-6.1-sol」, not the same words twice.
	api.teamData().ais = &heyaapi.AIs{Sources: []heyaapi.AISource{
		{ID: "tool:claude-opus", Label: "Opus 5.5", Kind: "account", Models: []heyaapi.AIModel{{Seat: "claude-opus", Label: "Opus 5.5 模型", Cost: &sub, State: "idle", Dispatchable: true}}},
		{ID: "tool:codex", Label: "Codex · gpt-6.1-sol", Kind: "account", Models: []heyaapi.AIModel{{Seat: "codex", Label: "GPT-6.1-Sol", Cost: &sub, State: "working", Dispatchable: true}}},
		{ID: "tool:codex-sol", Label: "Codex 只读 · gpt-6.1-sol", Kind: "account", Models: []heyaapi.AIModel{{Seat: "codex-sol", Label: "只读模型", Cost: &sub, State: "idle", Paused: true, Dispatchable: true}}},
		{ID: "tool:qoder", Label: "Qoder", Kind: "tool", Models: []heyaapi.AIModel{{Seat: "qoder", Label: "Qoder 模型", Cost: &free, State: "error", Dispatchable: true}}},
		{ID: "tool:doubao", Label: "豆包", Kind: "tool", Models: []heyaapi.AIModel{{Seat: "doubao", Label: "豆包模型", Cost: &free, State: "idle", Dispatchable: true}}},
	}}
	fillAgentsFromLegacy(api)
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.a.state.RefreshAgents(context.Background())
	h.waitUntil(t, "座位状态", func(s appstate.Snapshot) bool {
		return s.SeatStatus != nil && len(s.Seats) > 0 && s.Team.AIs != nil && s.Team.Policy != nil && h.a.state.AgentsView().Page != nil
	})
	tt := h.main(t)
	// Seats live in Settings now: the left column has no row for them.
	if tt.HasText("Seats") || tt.HasText("Dispatch on · 1 seat off") {
		t.Errorf("左栏还有座位：%q", tt.Texts())
	}
	mustClick(t, tt, "设置")
	tt = h.settings(t)
	tt.Frame()
	h.a.settingsTab = tabAIs
	h.a.aiManaging = true
	tt.Frame()
	tt.Frame()
	for _, tab := range []string{"设置", "Agent", "通用", "设备和账号"} {
		mustLabel(t, tt, tab)
	}
	// Neither of the owner's scripts is on this test Mac, so no Macs tab.
	if tt.HasText("Macs") {
		t.Error("Macs tab without heya-standby or the xhz pool")
	}
	// The tools are one list; each tool's models and their state tags are in
	// its details.
	mustClick(t, tt, "看Agent") // 供应商 is the AI page's first segment now
	tt.Frame()
	mustLabel(t, tt, "Codex · gpt-6.1-sol")
	openAgentTool(t, h.a, tt, "Codex · gpt-6.1-sol")
	if tt.HasText("在干活") {
		t.Fatal("model row should show usage, not a state tag")
	}
	openAgentTool(t, h.a, tt, "Codex 只读 · gpt-6.1-sol")
	mustLabel(t, tt, "开关 只读模型")
	openAgentTool(t, h.a, tt, "Opus 5.5")
	if tt.HasText("空闲") {
		t.Fatal("idle should be empty")
	}
	h.a.agentsTool = ""
	tt.Frame()
	if _, ok := tt.Find("开关 Opus 5.5"); !ok {
		t.Error("聊天 AI 也必须有暂停开关")
	}

	mustLabel(t, tt, "详情 Qoder")
	scrollTo(tt, "开关 Qoder")
	mustClick(t, tt, "开关 Qoder")
	h.waitUntil(t, "关掉 qoder", func(s appstate.Snapshot) bool { return !h.a.state.AgentsView().Busy })
	openAgentTool(t, h.a, tt, "Codex 只读 · gpt-6.1-sol")
	scrollTo(tt, "开关 只读模型")
	mustClick(t, tt, "开关 只读模型")
	h.waitUntil(t, "打开 codex-sol", func(s appstate.Snapshot) bool { return !h.a.state.AgentsView().Busy })
	d := api.agentsData()
	d.mu.Lock()
	bodies := append([]heyaapi.AgentsChange(nil), d.bodies...)
	d.mu.Unlock()
	if len(bodies) != 2 || bodies[0].Pauses[0] != (heyaapi.AgentPause{Target: "agent:qoder", Paused: true}) ||
		bodies[1].Pauses[0] != (heyaapi.AgentPause{Target: "model:codex-sol/default:codex-sol", Paused: false}) {
		t.Fatalf("开关请求不对：%v", bodies)
	}
	// The spans only show once the switch is off; turning it off lasts until midnight.
	showAgentSegment(h.a, tt, agentSegDivision)
	for i := 0; i < 20; i++ {
		tt.Scroll(600, 400, 0, -300)
		tt.Frame()
	}
	mustClick(t, tt, "转活开关")
	h.waitUntil(t, "关派单", func(s appstate.Snapshot) bool { return s.SeatSwitching == "" && s.SeatStatus.Dispatch.Off })
	tt.Frame()
	mustLabel(t, tt, "关闭多久")
	mustClick(t, tt, "两小时")
	h.waitUntil(t, "改两小时", func(s appstate.Snapshot) bool { return s.SeatSwitching == "" && len(api.switched()) == 2 })
	tt.Frame()
	mustClick(t, tt, "转活开关")
	h.waitUntil(t, "开派单", func(s appstate.Snapshot) bool { return s.SeatSwitching == "" && !s.SeatStatus.Dispatch.Off })
	if got, want := api.switched(), []string{"dispatch off midnight", "dispatch off 2h", "dispatch on"}; !reflect.DeepEqual(got, want) {
		t.Errorf("开关请求不对：%q，想要 %q", got, want)
	}

	// A switch heya refuses says why and changes nothing.
	d.mu.Lock()
	d.putErr = &heyaapi.Error{Status: 503}
	d.mu.Unlock()
	showAgentSegment(h.a, tt, agentSegAgents)
	h.a.agentsTool = ""
	tt.Frame()
	if hasLabel(tt, "详情 Qoder") {
		t.Fatal("paused Qoder must be in inactive group")
	}
	mustLabel(t, tt, "未启用 1 个")
	mustClick(t, tt, "未启用 1 个")
	tt.Frame()
	scrollTo(tt, "开关 Qoder")
	mustClick(t, tt, "开关 Qoder")
	h.waitUntil(t, "开关失败", func(s appstate.Snapshot) bool { return h.a.state.AgentsView().Error != "" })
	tt.Frame()
	if !tt.HasText("没能保存分工，请重试") {
		t.Errorf("开关失败没说原因：%q", tt.Texts())
	}
}

// The new task's Dispatch menu: the dispatch order, none, or a seat per job;
// a seat that is off cannot be picked.
func TestNewTaskDispatchMenu(t *testing.T) {
	api := seatsAPI()
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.waitUntil(t, "座位状态", func(s appstate.Snapshot) bool {
		return s.SeatStatus != nil && len(s.Seats) > 0 && s.Team.AIs != nil && s.Team.Policy != nil
	})
	tt := h.main(t)
	send := func(text string) heyaapi.CreateTaskRequest {
		t.Helper()
		api.mu.Lock()
		before := len(api.creates)
		api.mu.Unlock()
		h.a.sel, h.a.newDraft = selNew, text
		tt.Frame()
		mustClick(t, tt, "发送")
		h.waitUntil(t, "建任务", func(appstate.Snapshot) bool {
			api.mu.Lock()
			defer api.mu.Unlock()
			return len(api.creates) > before
		})
		api.mu.Lock()
		defer api.mu.Unlock()
		return api.creates[len(api.creates)-1]
	}
	if request := send("照常派"); request.Allow != nil {
		t.Errorf("默认 不该带 allow：%+v", request.Allow)
	}

	h.a.sel = selNew
	tt.Frame()
	mustClick(t, tt, "委派 · 默认")
	mustClick(t, tt, "不委派")
	tt.Frame()
	mustLabel(t, tt, "委派 · 不委派")
	if request := send("自己做"); request.Allow == nil || request.Allow.Write != nil || request.Allow.Review != nil || request.Allow.Draft != nil {
		t.Errorf("不用 应三类都是 null：%+v", request.Allow)
	}

	// Sent, the pick is gone: the next task is back on 默认 and carries no allow.
	h.a.sel = selNew
	tt.Frame()
	mustLabel(t, tt, "委派 · 默认")
	if request := send("下一单"); request.Allow != nil {
		t.Errorf("上一单的分工带到了下一单：%+v", request.Allow)
	}

	h.a.sel = selNew
	tt.Frame()
	mustClick(t, tt, "委派 · 默认")
	mustClick(t, tt, "编码")
	tt.Frame()
	if !tt.HasText("Codex 只读") || !tt.HasText("已暂停") {
		t.Errorf("关掉的座位应该变灰写 off：%q", tt.Texts())
	}
	if err := tt.Click("Codex 只读"); err == nil {
		tt.Frame()
		if strings.Contains(h.a.dispatchChipText(h.a.state.Snapshot()), "只读") {
			t.Error("关掉的座位也能选")
		}
	}
	mustClick(t, tt, "Qoder")
	tt.Frame()
	mustLabel(t, tt, "委派 · 编码 Qoder")
	request := send("指定写代码的座位")
	// Review skips codex-sol, which is off; draft takes its order's first.
	name := func(s *string) string {
		if s == nil {
			return "<nil>"
		}
		return *s
	}
	if request.Allow == nil || name(request.Allow.Write) != "qoder" || name(request.Allow.Review) != "qoder" || name(request.Allow.Draft) != "qoder" {
		t.Errorf("分别指定的 allow 不对：%s %s %s", name(request.Allow.Write), name(request.Allow.Review), name(request.Allow.Draft))
	}
}

// While dispatch is off, 默认 hands nothing out (heya's startTask): the
// chip says so, and a role left on 默认 goes out as none.
func TestNewTaskDispatchMenuWhileOff(t *testing.T) {
	api := seatsAPI()
	api.seatStatus.Dispatch = heyaapi.DispatchState{Off: true}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.waitUntil(t, "座位状态", func(s appstate.Snapshot) bool {
		return s.SeatStatus != nil && len(s.Seats) > 0 && s.Team.AIs != nil && s.Team.Policy != nil
	})
	tt := h.main(t)
	h.a.sel = selNew
	tt.Frame()
	mustClick(t, tt, "委派 · 默认（委派已关闭）")
	if !tt.HasText("委派已关闭") {
		t.Errorf("默认 一项没说派单关着：%q", tt.Texts())
	}
	mustClick(t, tt, "编码")
	tt.Frame()
	mustClick(t, tt, "Qoder")
	tt.Frame()
	mustLabel(t, tt, "委派 · 编码 Qoder")
	api.mu.Lock()
	before := len(api.creates)
	api.mu.Unlock()
	h.a.newDraft = "只写代码派出去"
	tt.Frame()
	mustClick(t, tt, "发送")
	h.waitUntil(t, "建任务", func(appstate.Snapshot) bool {
		api.mu.Lock()
		defer api.mu.Unlock()
		return len(api.creates) > before
	})
	api.mu.Lock()
	request := api.creates[len(api.creates)-1]
	api.mu.Unlock()
	if request.Allow == nil || request.Allow.Write == nil || *request.Allow.Write != "qoder" || request.Allow.Review != nil || request.Allow.Draft != nil {
		t.Errorf("关着时没指定的类应是 null：%+v", request.Allow)
	}
}

func TestUntilText(t *testing.T) {
	h := newTestApp(t, &testAPI{}, true)
	ms := func(t time.Time) *int64 { v := t.UnixMilli(); return &v }
	for _, c := range []struct {
		until *int64
		want  string
	}{
		{nil, "直到我打开"},
		{ms(time.Date(2026, 10, 28, 0, 0, 0, 0, time.Local)), "到今晚零点"},
		{ms(testNow.Add(2 * time.Hour)), "到 17:04"},
		{ms(time.Date(2026, 10, 30, 0, 0, 0, 0, time.Local)), "到 10月30日 00:00"},
	} {
		if got := h.a.untilText(c.until); got != c.want {
			t.Errorf("到期时间写成「%s」，想要「%s」", got, c.want)
		}
	}
}

func TestQuotaText(t *testing.T) {
	h := newTestApp(t, &testAPI{}, true)
	ms := func(t time.Time) *int64 { v := t.UnixMilli(); return &v }
	for _, c := range []struct {
		window      heyaapi.QuotaWindow
		used, reset string
	}{
		{heyaapi.QuotaWindow{Window: "week", Used: 0}, "已用 0%", ""},
		{heyaapi.QuotaWindow{Window: "5h", Used: 16.4, ResetsAt: ms(testNow.Add(2 * time.Hour))}, "已用 16%", "重置于 17:04"},
		{heyaapi.QuotaWindow{Window: "week", Used: 40, ResetsAt: ms(time.Date(2026, 10, 28, 3, 0, 0, 0, time.Local))}, "已用 40%", "明天重置于 03:00"},
		{heyaapi.QuotaWindow{Window: "week", Used: 9, ResetsAt: ms(time.Date(2026, 11, 4, 13, 36, 0, 0, time.Local))}, "已用 9%", "重置于 11月4日 13:36"},
		{heyaapi.QuotaWindow{Window: "week", Used: 40, ResetsAt: ms(testNow.Add(-time.Minute))}, "已重置", ""},
	} {
		if used, reset := h.a.quotaText(c.window); used != c.used || reset != c.reset {
			t.Errorf("额度写成「%s」「%s」，想要「%s」「%s」", used, reset, c.used, c.reset)
		}
	}
}

func TestQuotaAge(t *testing.T) {
	h := newTestApp(t, &testAPI{}, true)
	for _, c := range []struct {
		at   time.Time
		want string
	}{
		{testNow.Add(-29 * time.Minute), ""},
		{testNow.Add(-32 * time.Minute), "读于 " + testNow.Add(-32*time.Minute).Format("15:04")},
		{testNow.Add(-24 * time.Hour), "读于 " + testNow.Add(-24*time.Hour).Format("1月2日 15:04")},
	} {
		if got := h.a.quotaAge(c.at.UnixMilli()); got != c.want {
			t.Errorf("数据时间写成「%s」，想要「%s」", got, c.want)
		}
	}
}

// The seats page sets a Claude or Codex seat's model, then its tier from
// those the model takes; a local seat has no menu.
func TestAgentModelRowsShowModelAndEffort(t *testing.T) {
	api := seatsAPI()
	str := func(s string) *string { return &s }
	api.seats.Seats[0].Model, api.seats.Seats[0].Effort = str("claude-opus-5-5"), str("low")
	api.seats.Seats[1].Model, api.seats.Seats[1].Effort = str("gpt-6.1-sol"), str("medium")
	api.seats.Seats[2].Model = str("gpt-6.1-sol")
	api.seats.Seats = append(api.seats.Seats, heyaapi.Seat{Name: "local-qwen", Label: "本地 Qwen", Adapter: "claude", Cost: "free", Local: true, Model: str("qwen36")})
	api.seatStatus.Seats = append(api.seatStatus.Seats, heyaapi.SeatStatus{Name: "local-qwen", State: "idle"})
	all := []string{"low", "medium", "high", "xhigh", "max", "ultra"}
	api.seats.Models = heyaapi.SeatModels{
		Claude: []heyaapi.ModelOption{{ID: "claude-opus-5-5", Label: "Opus 5.5", Efforts: all[:5]}, {ID: "claude-sonnet-5-5", Label: "Sonnet 5.5", Efforts: all[:5]}},
		Codex:  []heyaapi.ModelOption{{ID: "gpt-6-astra", Label: "GPT-6-Astra", Efforts: all}, {ID: "gpt-6-luna", Label: "GPT-6-Luna", Efforts: []string{"low", "max"}, DefaultEffort: str("max")}},
	}
	fillAgentsFromLegacy(api)
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.a.state.RefreshAgents(context.Background())
	h.waitUntil(t, "座位状态", func(s appstate.Snapshot) bool {
		return s.SeatStatus != nil && len(s.SeatModels.Codex) > 0 && h.a.state.AgentsView().Page != nil
	})
	tt := h.settings(t)
	h.a.selectSettings()
	h.a.settingsTab = tabAIs
	h.a.aiManaging = true
	tt.Frame()
	tt.Frame()
	mustClick(t, tt, "看Agent") // 供应商 is the AI page's first segment now
	tt.Frame()
	// A seat's model switch lives in its tool's model row ⋯ menu; the
	// row itself names the model the catalog lists for the tool.
	for _, tool := range []string{"Opus 5.5", "Codex · gpt-6.1-sol", "本地 Qwen"} {
		mustLabel(t, tt, tool)
		mustLabel(t, tt, "default · 默认 "+tool)
	}
	// Each seat's model and tier is on its model row (keeps it in
	// the tool's details), and a local seat has its model menu too.
	for tool, texts := range map[string][]string{"Opus 5.5": {"打开 Opus 5.5 的操作", "Opus 5.5 的默认强度", "低"}, "Codex · gpt-6.1-sol": {"打开 Codex · gpt-6.1-sol 的操作", "Codex · gpt-6.1-sol 的默认强度", "中"}} {
		openAgentTool(t, h.a, tt, tool)
		for _, text := range texts {
			if !tt.HasText(text) {
				t.Errorf("「%s」详情里没有「%s」：%q", tool, text, tt.Texts())
			}
		}
	}
	openAgentTool(t, h.a, tt, "本地 Qwen")
	mustLabel(t, tt, "打开 本地 Qwen 的操作")
	mustLabel(t, tt, "本地 Qwen 的默认强度")
	mustLabel(t, tt, "默认")
	if tt.HasText("qwen36") {
		t.Fatal("duplicate current model should be absent")
	}
	if _, ok := tt.Access("本地 Qwen 的模型操作"); !ok {
		t.Errorf("本地模型的座位应有模型菜单：%q", tt.Texts())
	}
	openAgentTool(t, h.a, tt, "Codex · gpt-6.1-sol")
	mustClick(t, tt, "Codex · gpt-6.1-sol 的模型操作")
	tt.Frame()
	// The menu starts a task (this seat cannot hold the chat); changing the model is the model picker's (2026-11-23).
	mustLabel(t, tt, "新建任务 Codex · gpt-6.1-sol")
	if hasLabel(tt, "换模型 Codex · gpt-6.1-sol") || tt.HasText("GPT-6-Astra") || tt.HasText("思考强度") {
		t.Fatalf("模型行菜单里不该再有换模型和模型、档位列表：%q", tt.Texts())
	}
	if got := api.switched(); len(got) != 0 {
		t.Fatalf("不该发换模型请求：%v", got)
	}
}

// Two seats on one model share a short name; the Dispatch chip and menu tell
// them apart by tier, and a seat with none keeps its name alone.
func TestDispatchNamesSeatsWithTheirTier(t *testing.T) {
	low, medium := "low", "medium"
	snapshot := appstate.Snapshot{Seats: []heyaapi.Seat{
		{Name: "claude-opus", Label: "Opus 5.5", Short: "Opus", Effort: &low},
		{Name: "claude-sonnet", Label: "Opus 5.5", Short: "Opus", Effort: &medium},
		{Name: "qoder", Label: "Qoder"},
	}}
	for name, want := range map[string]string{"claude-opus": "Opus · 低", "claude-sonnet": "Opus · 中", "qoder": "Qoder"} {
		if got := seatName(snapshot, &name); got != want {
			t.Errorf("seatName(%s) = %q，要 %q", name, got, want)
		}
	}
}

// The seat's chat and new-task actions moved into the model row's ⋯ menu
//; only a seat that can lead or hold the chat offers them.
func TestSeatSessionActionsRespectCapabilities(t *testing.T) {
	api := seatsAPI()
	api.seats.Main = &heyaapi.MainSeat{Seat: "codex", Label: "Codex"}
	fillAgentsFromLegacy(api)
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.a.state.RefreshAgents(context.Background())
	h.waitUntil(t, "座位", func(s appstate.Snapshot) bool {
		return len(s.Seats) > 0 && h.a.state.AgentsView().Page != nil
	})
	h.a.settingsTab = tabAIs
	h.a.aiManaging = true
	h.a.selectSettings()
	tt := h.settings(t)
	tt.Frame()
	openAgentTool(t, h.a, tt, "Opus 5.5")
	mustClick(t, tt, "Opus 5.5 的模型操作")
	tt.Frame()
	if hasLabel(tt, "换模型 Opus 5.5") {
		t.Fatal("模型行菜单里不该再有换模型")
	}
	mustClick(t, tt, "用作聊天 Opus 5.5")
	h.waitUntil(t, "换主会话命令", func(s appstate.Snapshot) bool { api.mu.Lock(); defer api.mu.Unlock(); return len(api.sendCalls) == 1 })
	api.mu.Lock()
	sent := api.sendCalls[0].Text
	api.mu.Unlock()
	if sent != "/seat claude-opus" || h.a.sel != selChat {
		t.Fatalf("切换命令或页面不对: %s %s", sent, h.a.sel)
	}
	openAgentTool(t, h.a, tt, "Opus 5.5")
	mustClick(t, tt, "Opus 5.5 的模型操作")
	tt.Frame()
	mustClick(t, tt, "新建任务 Opus 5.5")
	if h.a.sel != selNew || h.a.newSeat != "claude-opus" {
		t.Fatal("任务没有预选主会话座位")
	}
	// A free text seat takes neither.
	openAgentTool(t, h.a, tt, "Qoder")
	mustClick(t, tt, "Qoder 的模型操作")
	tt.Frame()
	if hasLabel(tt, "用作聊天 Qoder") || hasLabel(tt, "新建任务 Qoder") {
		t.Fatalf("文本座位虚构会话能力：%v", tt.Texts())
	}
}

func TestSeatPriorityDoesNotMutateSnapshotsAndFiltersDispatchCandidates(t *testing.T) {
	original := heyaapi.SeatRoles{Write: []string{"codex"}, Review: []string{"qoder", "codex-sol"}, Draft: []string{"qoder"}}
	changed := heyaapi.SeatRoles{Write: append([]string(nil), original.Write...), Review: []string{}, Draft: append([]string(nil), original.Draft...)}
	changed.Write[0] = "other"
	if original.Write[0] != "codex" || len(original.Review) != 2 || len(changed.Review) != 0 {
		t.Fatal("编辑修改了旧快照")
	}
	api := seatsAPI()
	snap := appstate.Snapshot{Seats: api.seats.Seats, SeatStatus: &api.seatStatus}
	for _, seat := range dispatchSeats(snap) {
		if seat.Name == "claude-opus" {
			t.Fatal("未接 aiw 的主会话座位被当成可派单")
		}
	}
	snap.SeatRoles = changed
	if got := defaultRoleSeat(snap, "review"); got != nil {
		t.Fatal("空列表仍派单")
	}
	snap.SeatRoles = original
	snap.SeatStatus.Dispatch.Off = true
	if got := defaultRoleSeat(snap, "review"); got != nil {
		t.Fatal("排序打开了派单总开关")
	}
}

// scrollTo scrolls Settings until label is well inside the window.
func scrollTo(tt *ui.Tester, label string) {
	for i := 0; i < 20; i++ {
		box, ok := tt.Find(label)
		if ok && box.Y > 0 && box.Y < 600 {
			return
		}
		dy := float32(300)
		if ok && box.Y <= 0 {
			dy = -300
		}
		tt.Scroll(600, 400, 0, dy)
		tt.Frame()
	}
}
