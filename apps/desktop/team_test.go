package main

import (
	"context"
	"fmt"
	"github.com/egoist/mygo/ui"
	"os"
	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

func divisionFixture() *testAPI {
	api := seatsAPI()
	sub, free := "subscription", "free"
	api.teamData().ais = &heyaapi.AIs{Sources: []heyaapi.AISource{
		{ID: "account:sample", Label: "示例订阅", Kind: "account", Vendor: "示例厂商", Trusted: true, Quota: []heyaapi.QuotaWindow{{Window: "week", Used: 28}}, Models: []heyaapi.AIModel{{Seat: "codex", Label: "订阅 AI", Dispatchable: true, CanWrite: true, Cost: &sub, State: "working", UsedBy: []string{"写代码"}, Recent: &heyaapi.AIRecent{ID: 23, Title: "整理工具说明"}}}},
		{ID: "tool:sample", Label: "示例工具", Kind: "tool", Vendor: "示例工具", Models: []heyaapi.AIModel{{Seat: "qoder", Label: "免费 AI", Dispatchable: true, CanWrite: true, Cost: &free, State: "idle", UsedBy: []string{"调研"}}}},
	}}
	api.teamData().policy = heyaapi.Team{UpdatedAt: 7, DispatchOn: true, Guards: map[string]bool{"cross-vendor-review": true, "private-to-trusted": true}, Fallback: map[string][]string{}, Rules: []heyaapi.TeamRule{
		{ID: 1, Revision: 3, Kind: "写代码", Lane: "write", Seats: []string{"codex", "qoder"}, Uses: 34},
		{ID: 2, Revision: 1, Kind: "调研", Lane: "draft", Seats: []string{"qoder"}, Uses: 12},
	}}
	fillAgentsFromLegacy(api)
	return api
}
func readyTeam(t *testing.T, api *testAPI) *testApp {
	t.Helper()
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.a.selectSettings()
	h.a.aiManaging = true
	h.waitUntil(t, "分工", func(s appstate.Snapshot) bool {
		return s.Team.Policy != nil && s.Team.AIs != nil && s.SeatStatus != nil && h.a.state.AgentsView().Page != nil
	})
	return h
}
func teamTester(h *testApp) *ui.Tester {
	return ui.NewTester(func(c *ui.Context) {
		ui.Column(c).Fill().Children(func() { h.a.aiTab(c, h.a.state.Snapshot(), 900) })
		h.a.teamRuleModal(c)
	}, 900, 3200)
}
func TestTeamPageWithAndWithoutRules(t *testing.T) {
	for _, rules := range []bool{true, false} {
		t.Run(map[bool]string{true: "有规则", false: "无规则"}[rules], func(t *testing.T) {
			api := divisionFixture()
			if !rules {
				api.teamData().policy.Rules = nil
			}
			h := readyTeam(t, api)
			tt := teamTester(h)
			showAgentSegment(h.a, tt, agentSegDivision)
			mustLabel(t, tt, "分工")
			mustLabel(t, tt, "通用规则")
			showAgentSegment(h.a, tt, agentSegDivision)
			mustLabel(t, tt, "规则")
			if rules {
				mustLabel(t, tt, "写代码")
				mustLabel(t, tt, "用过 34 次")
				mustLabel(t, tt, "先用订阅 AI，不行再用免费 AI")
			} else {
				mustLabel(t, tt, "你在任务卡上换过人，Heya 会记住你的习惯，到时候问你。")
			}
			if tt.HasText("上移") || tt.HasText("下移") || tt.HasText("以后这类都这样") {
				t.Fatal(tt.Texts())
			}
		})
	}
}
func TestFriendSingleSubscriptionHidesRulesAndGuard(t *testing.T) {
	api := divisionFixture()
	api.teamData().ais.Sources = api.teamData().ais.Sources[:1]
	h := readyTeam(t, api)
	h.a.reports = "https://example.com/reports"
	tt := teamTester(h)
	showAgentSegment(h.a, tt, agentSegDivision)
	mustLabel(t, tt, "分工")
	for _, hidden := range []string{"允许 Agent 把活转给别的 Agent", "换一家公司检查", "刷新"} {
		if tt.HasText(hidden) {
			t.Errorf("单订阅不应显示 %s", hidden)
		}
	}
	if hasLabel(tt, "规则") {
		t.Error("单订阅不应显示规则块")
	}
	// The connected computer's two switches stay ( ④a): no other
	// provider to review with, but the privacy mask still matters.
	for _, shown := range []string{"通用规则", "主导不动手", "隐私遮罩"} {
		mustLabel(t, tt, shown)
	}
	if hasLabel(tt, "看规则") {
		t.Error("单订阅不应有规则分段")
	}
}
func TestPausedSourceDisablesModelsAndChat(t *testing.T) {
	api := divisionFixture()
	api.teamData().ais.Sources[0].Paused = true
	// heya reports a paused source's models paused too.
	api.teamData().ais.Sources[0].Models[0].Paused = true
	api.seats.Seats[1].CanMain = true
	fillAgentsFromLegacy(api)
	h := readyTeam(t, api)
	tt := teamTester(h)
	// Its only account is paused, so the tool is off and sits under 未启用.
	tt.Frame()
	mustClick(t, tt, "看Agent") // 供应商 is the AI page's first segment now
	tt.Frame()
	mustClick(t, tt, "未启用 1 个")
	tt.Frame()
	openAgentTool(t, h.a, tt, "示例订阅", true)
	if !tt.HasText("已暂停") {
		t.Fatal(tt.Texts())
	}
	if info, ok := tt.Access("开关 订阅 AI"); !ok || !info.Disabled {
		t.Fatalf("暂停来源的模型开关仍可用: %v", info.Disabled)
	}
	mustClick(t, tt, "订阅 AI 的模型操作")
	tt.Frame()
	for _, label := range []string{"用作聊天 订阅 AI", "新建任务 订阅 AI"} {
		if info, ok := tt.Access(label); !ok || !info.Disabled {
			t.Fatalf("暂停来源的「%s」应在菜单里且不能点: ok=%v disabled=%v", label, ok, info.Disabled)
		}
	}
	_ = tt.Click("用作聊天 订阅 AI")
	_ = tt.Click("新建任务 订阅 AI")
	*h.a.agentMenu("card:model:codex") = false
	tt.Frame()
	_ = tt.Click("开关 订阅 AI")
	api.teamData().mu.Lock()
	calls := len(api.teamData().calls)
	api.teamData().mu.Unlock()
	api.mu.Lock()
	sent := len(api.sendCalls)
	api.mu.Unlock()
	if calls != 0 || sent != 0 {
		t.Fatal("来源已暂停仍可操作子模型或聊天")
	}
	// The tool's own switch turns it back on; heya pauses the account under it.
	mustClick(t, tt, "开关 示例订阅")
	h.waitUntil(t, "恢复来源", func(s appstate.Snapshot) bool { return !h.a.state.AgentsView().Busy })
	d := api.agentsData()
	d.mu.Lock()
	bodies := append([]heyaapi.AgentsChange(nil), d.bodies...)
	d.mu.Unlock()
	if len(bodies) != 1 || len(bodies[0].Pauses) != 1 || bodies[0].Pauses[0] != (heyaapi.AgentPause{Target: "agent:sample", Paused: false}) {
		t.Fatal(bodies)
	}
	h.a.newSeat = "codex"
	if h.a.taskSeat(appstate.Snapshot{Seats: api.seats.Seats, Team: h.a.state.Snapshot().Team}) != "" {
		t.Fatal("暂停模型还被新任务采用")
	}
}
func TestTeamConflictRefreshesWithoutOverwrite(t *testing.T) {
	api := divisionFixture()
	h := readyTeam(t, api)
	api.teamData().mu.Lock()
	api.teamData().policy.Rules[0].Revision = 4
	api.teamData().policy.Rules[0].Kind = "刚改过的名字"
	api.teamData().err = &heyaapi.Error{Status: 409}
	api.teamData().mu.Unlock()
	tt := teamTester(h)
	showAgentSegment(h.a, tt, agentSegDivision)
	mustClick(t, tt, "调研 的更多操作")
	tt.Frame()
	mustClick(t, tt, "改 调研")
	tt.Frame()
	mustClick(t, tt, "确认保存")
	h.waitUntil(t, "冲突刷新", func(s appstate.Snapshot) bool {
		return !s.Team.Busy && strings.Contains(s.Team.Error, "这条刚被改过") && s.Team.Policy.Rules[0].Revision == 4
	})
	tt.Frame()
	mustLabel(t, tt, "这条刚被改过，已刷新，请核对后再改")
	mustLabel(t, tt, "刚改过的名字")
	api.teamData().mu.Lock()
	defer api.teamData().mu.Unlock()
	if len(api.teamData().calls) != 1 {
		t.Fatal("冲突被自动重试")
	}
}
func TestTeamDraftConfirmationAndRuleActions(t *testing.T) {
	api := divisionFixture()
	h := readyTeam(t, api)
	tt := teamTester(h)
	showAgentSegment(h.a, tt, agentSegDivision)
	// No 用一句话加规则 on 分工 (老板 via); the draft card itself is unchanged.
	if strings.Contains(strings.Join(tt.Texts(), " "), "用一句话加规则") {
		t.Fatal("分工 has no 用一句话加规则", tt.Texts())
	}
	h.a.teamForm = teamForm{open: true, lane: "write", baseRules: slices.Clone(h.a.state.Snapshot().Team.Policy.Rules)}
	tt.Frame()
	h.a.teamForm.text = "调研先用免费的"
	mustClick(t, tt, "生成草稿")
	waitFor(t, func() bool { tt.Frame(); return h.a.teamForm.ready })
	if len(api.teamData().calls) != 0 {
		t.Fatal("草稿未确认就写入")
	}
	mustClick(t, tt, "确认保存")
	h.waitUntil(t, "规则更新", func(s appstate.Snapshot) bool { return !s.Team.Busy && s.Team.Policy.Rules[1].Revision == 2 })
	tt.Frame()
	mustClick(t, tt, "调研 的更多操作")
	tt.Frame()
	mustClick(t, tt, "改 调研")
	tt.Frame()
	cloudShot(t, tt, "division-rule-edit")
	h.a.teamForm.kind = "查资料"
	mustClick(t, tt, "确认保存")
	h.waitUntil(t, "改名", func(s appstate.Snapshot) bool { return !s.Team.Busy && s.Team.Policy.Rules[1].Kind == "查资料" })
	h.a.ask = func(string, string, string, string) bool { return true }
	tt.Frame()
	mustClick(t, tt, "查资料 的更多操作")
	tt.Frame()
	mustClick(t, tt, "删除 查资料")
	h.waitUntil(t, "删除", func(s appstate.Snapshot) bool { return !s.Team.Busy && len(s.Team.Policy.Rules) == 1 })
}
func TestTaskPickAndRuleOffer(t *testing.T) {
	for _, action := range []string{"accept", "dismiss"} {
		t.Run(action, func(t *testing.T) {
			api := divisionFixture()
			h := readyTeam(t, api)
			seat := "qoder"
			task := heyaapi.Task{ID: 42, PausedAIs: []string{"qoder"}, Pick: &heyaapi.TeamPick{Lanes: map[string]heyaapi.PickLane{"write": {Seat: &seat, Reason: "没判出是什么活，用默认分工"}}}}
			tt := ui.NewTester(func(c *ui.Context) { ui.Column(c).Children(func() { h.a.taskTeam(c, task, h.a.state.Snapshot()) }) }, 900, 900)
			if texts := strings.Join(tt.Texts(), " "); strings.Contains(texts, "已暂停") || strings.Contains(texts, "没判出是什么活") {
				t.Fatal(tt.Texts())
			}
			if tt.HasText("以后这类都这样") || tt.HasText("不用") {
				t.Fatal("client invented an offer", tt.Texts())
			}
			task.RuleOffer = &heyaapi.RuleOffer{Kind: "写代码", Lane: "write", Seat: seat, Label: "免费 AI"}
			tt.Frame()
			mustLabel(t, tt, "以后「写代码」这类活的写代码都交给 免费 AI？")
			mustClick(t, tt, map[string]string{"accept": "好", "dismiss": "不用"}[action])
			waitFor(t, func() bool {
				tt.Frame()
				return !tt.HasText("以后「写代码」这类活的写代码都交给 免费 AI？")
			})
			d := api.teamData()
			d.mu.Lock()
			defer d.mu.Unlock()
			if len(d.calls) != 1 || d.calls[0] != "POST /app/team/offers/"+action || d.bodies[0]["taskId"] != int64(42) {
				t.Fatal(d.calls, d.bodies)
			}
			if action == "accept" && *d.bodies[0]["expectedRevision"].(*int) != 3 {
				t.Fatal(d.bodies)
			}
			if action == "dismiss" && len(d.bodies[0]) != 1 {
				t.Fatal(d.bodies)
			}
		})
	}
}

func TestRuleOfferFailureKeepsQuestion(t *testing.T) {
	for _, code := range []int{409, 503} {
		t.Run(fmt.Sprint(code), func(t *testing.T) {
			api := divisionFixture()
			api.teamData().err = &heyaapi.Error{Status: code}
			h := readyTeam(t, api)
			task := heyaapi.Task{ID: 42, RuleOffer: &heyaapi.RuleOffer{Kind: "写代码", Lane: "write", Seat: "qoder", Label: "免费 AI"}}
			tt := ui.NewTester(func(c *ui.Context) { ui.Column(c).Children(func() { h.a.taskTeam(c, task, h.a.state.Snapshot()) }) }, 900, 900)
			mustClick(t, tt, "好")
			h.waitUntil(t, "失败原因", func(s appstate.Snapshot) bool { return !s.Team.Busy && s.Team.Error != "" })
			tt.Frame()
			mustLabel(t, tt, "以后「写代码」这类活的写代码都交给 免费 AI？")
			mustLabel(t, tt, h.a.state.Snapshot().Team.Error)
			api.teamData().mu.Lock()
			defer api.teamData().mu.Unlock()
			if len(api.teamData().calls) != 1 {
				t.Fatal("failure retried")
			}
		})
	}
}

func TestDivisionSettingsShots(t *testing.T) {
	api := divisionFixture()
	h := readyTeam(t, api)
	// No real account or device identity; render every page without a native window.
	for _, tab := range []string{tabAIs, tabDevices} {
		h.a.settingsTab = tab
		tt := ui.NewTester(h.a.settingsView, 1040, 1500)
		if tab == tabDevices {
			for _, text := range []string{"Heya 账号", "我的设备", "这台的连接"} {
				mustLabel(t, tt, text)
			}
		}
		for _, dark := range []bool{false, true} {
			tt.SetDark(dark)
			tt.Frame()
			if dir := os.Getenv("HEYA_SHOT"); dir != "" {
				saveShot(t, tt, filepath.Join(dir, tab+map[bool]string{false: "-light", true: "-dark"}[dark]+".png"))
			}
		}
	}
	h.a.reports = "https://example.com/reports"
	h.a.settingsTab = tabAIs
	for _, single := range []bool{false, true} {
		if single {
			api.teamData().mu.Lock()
			api.teamData().ais.Sources = api.teamData().ais.Sources[:1]
			api.teamData().mu.Unlock()
			h.a.state.RefreshTeam(context.Background())
		}
		tt := ui.NewTester(h.a.settingsView, 1040, 1500)
		for _, dark := range []bool{false, true} {
			tt.SetDark(dark)
			tt.Frame()
			if dir := os.Getenv("HEYA_SHOT"); dir != "" {
				saveShot(t, tt, filepath.Join(dir, "friend-"+map[bool]string{true: "subscription", false: "subscription-tool"}[single]+map[bool]string{false: "-light", true: "-dark"}[dark]+".png"))
			}
		}
	}
}

// Paused choices must be visibly unavailable in all client entry points;
// server admission remains authoritative when a pause arrives after a click.
func TestPausedAIIsSkippedByNewTaskDispatchReviewAndSwitch(t *testing.T) {
	api := divisionFixture()
	api.teamData().ais.Sources[0].Paused = true
	api.seatStatus.Seats[1].Disabled = true
	h := readyTeam(t, api)
	snapshot := h.a.state.Snapshot()
	h.a.newSeat = "codex"
	if h.a.taskSeat(snapshot) != "" {
		t.Fatal("新任务仍选暂停 AI")
	}
	for _, lane := range []string{"write", "review", "draft"} {
		h.a.newAllow = map[string]*string{lane: &h.a.newSeat}
		got := h.a.taskAllow(snapshot)
		if got.Write != nil && *got.Write == "codex" || got.Review != nil && *got.Review == "codex" || got.Draft != nil && *got.Draft == "codex" {
			t.Fatal("暂停 AI 留在任务名单")
		}
	}
	h.a.newAllow = nil
	for _, lane := range []string{"write", "review"} {
		tt := ui.NewTester(func(c *ui.Context) { h.a.dispatchChip(c, h.a.state.Snapshot()) }, 900, 600)
		h.a.dispatchMenu = true
		h.a.dispatchRole = lane
		tt.Frame()
		if !tt.HasText("已暂停") {
			t.Fatal(tt.Texts())
		}
		_ = tt.Click("Codex")
		tt.Frame()
		if chosen := h.a.newAllow[lane]; chosen != nil && *chosen == "codex" {
			t.Fatal("暂停 AI 还能点名")
		}
	}
	current := "claude-opus"
	task := heyaapi.Task{ID: 11, Seat: &current, Status: "running"}
	tt := ui.NewTester(func(c *ui.Context) { h.a.taskModelChip(c, task, snapshot.Seats, h.a.state.Snapshot()) }, 900, 600)
	h.a.taskModelMenu = true
	tt.Frame()
	_ = tt.Click("Codex · gpt-6.1-sol")
	api.mu.Lock()
	defer api.mu.Unlock()
	if len(api.seatSwitches) != 0 {
		t.Fatal("暂停 AI 还能换人", api.seatSwitches)
	}
}

func TestSourceCostAndQuotaAreNeverGuessed(t *testing.T) {
	api := divisionFixture()
	unknown := &api.teamData().ais.Sources[0]
	unknown.Quota = nil
	unknown.Models[0].Cost = nil
	fillAgentsFromLegacy(api)
	h := readyTeam(t, api)
	tt := teamTester(h)
	openAgentTool(t, h.a, tt, "示例订阅")
	mustLabel(t, tt, "未核实")
	if tt.HasText("已用 0%") {
		t.Fatal("未知额度显示为零")
	}
	for value, want := range map[string]string{"free": "免费", "subscription": "订阅额度", "credits": "积分", "metered": "按量", "future": "未核实"} {
		if got := aiCost(heyaapi.AIModel{Cost: &value}); got != want {
			t.Fatal(value, got, want)
		}
	}
}

func TestSourceQuotaShowsReadingTime(t *testing.T) {
	api := divisionFixture()
	api.teamData().ais.Sources[0].QuotaAt = testNow.Add(-time.Hour).UnixMilli()
	h := readyTeam(t, api)
	tt := teamTester(h)
	openAgentTool(t, h.a, tt, "示例订阅")
	mustLabel(t, tt, "本周已用 28%")
	mustLabel(t, tt, "读于 14:04")
}

func TestDevicesAlwaysShowsDeviceName(t *testing.T) {
	h := readyTeam(t, divisionFixture())
	for _, missing := range []bool{false, true} {
		snapshot := h.a.state.Snapshot()
		snapshot.DeviceName = "示例 Mac"
		snapshot.Standby.Missing = missing
		tt := ui.NewTester(func(c *ui.Context) { h.a.devicesTab(c, snapshot) }, 900, 1800)
		mustLabel(t, tt, "示例 Mac")
	}
}

func TestRecentAssignmentsAreOneLineEach(t *testing.T) {
	api := divisionFixture()
	seat, other, kind := "codex", "qoder", "写代码"
	api.teamData().policy.Recent = []heyaapi.RecentPick{{TaskID: 8, Title: "最近的任务", Pick: heyaapi.TeamPick{Kind: &kind, Lanes: map[string]heyaapi.PickLane{"write": {Seat: &seat, Reason: "适合这类活"}, "draft": {Seat: &other, Reason: "没判出是什么活，用默认分工"}}}}}
	for i := 0; i < 4; i++ {
		api.teamData().policy.Recent = append(api.teamData().policy.Recent, heyaapi.RecentPick{TaskID: int64(7 - i), Title: fmt.Sprintf("点名任务%d", i), Pick: heyaapi.TeamPick{By: "named", Lanes: map[string]heyaapi.PickLane{"write": {Seat: &seat, Reason: "按你点名的 AI"}}}})
	}
	//: picks that only followed the default split are not listed.
	api.teamData().policy.Recent = append(api.teamData().policy.Recent,
		heyaapi.RecentPick{TaskID: 2, Title: "照默认的任务", Pick: heyaapi.TeamPick{By: "auto", Lanes: map[string]heyaapi.PickLane{"write": {Seat: &seat, Reason: "沿用原有分工"}}}},
		heyaapi.RecentPick{TaskID: 1, Title: "转活关着的任务", Pick: heyaapi.TeamPick{By: "off", Lanes: map[string]heyaapi.PickLane{"write": {Reason: "互相交活关着，点名仍可派"}}}},
		//: heya marks a default lane; its reason may be in English, so the words cannot tell.
		heyaapi.RecentPick{TaskID: 11, Title: "英文默认的任务", Pick: heyaapi.TeamPick{By: "auto", Lanes: map[string]heyaapi.PickLane{"write": {Seat: &seat, Reason: "Using Default roles", ByDefault: true}}}})
	h := readyTeam(t, api)
	tt := teamTester(h)
	showAgentSegment(h.a, tt, agentSegDivision)
	mustLabel(t, tt, "最近分得不一样的单")
	mustLabel(t, tt, "最近的任务：订阅 AI 做 · 免费 AI 起草")
	// Only reasons that differ from the default split show.
	mustLabel(t, tt, "做：适合这类活")
	if tt.HasText("沿用原有分工") || strings.Contains(strings.Join(tt.Texts(), " "), "用默认分工") || tt.HasText("点名任务3：订阅 AI 做") {
		t.Fatal(tt.Texts())
	}
	mustLabel(t, tt, "再看 2 单")
	cloudShot(t, tt, "division-history")
	mustClick(t, tt, "最近分工全部")
	tt.Frame()
	mustLabel(t, tt, "点名任务3：订阅 AI 做")
	joined := strings.Join(tt.Texts(), " ")
	if strings.Contains(joined, "照默认的任务") || strings.Contains(joined, "转活关着的任务") || strings.Contains(joined, "英文默认的任务") || strings.Contains(joined, "Using Default roles") {
		t.Fatal("按默认分工的不该列出", tt.Texts())
	}
	texts := tt.Texts()
	if slices.Index(texts, "最近分得不一样的单") < slices.Index(texts, "规则") || strings.Contains(strings.Join(texts, " "), "用一句话加规则") {
		t.Fatal("the recent picks are in 规则, with no 用一句话加规则", texts)
	}
}

func TestRecentHiddenWhenAllFollowDefault(t *testing.T) {
	api := divisionFixture()
	seat := "codex"
	for i := 0; i < 5; i++ {
		api.teamData().policy.Recent = append(api.teamData().policy.Recent, heyaapi.RecentPick{TaskID: int64(9 - i), Title: fmt.Sprintf("任务%d", i), Pick: heyaapi.TeamPick{By: "auto", Lanes: map[string]heyaapi.PickLane{"write": {Seat: &seat, Reason: "没判出是什么活，用默认分工"}, "review": {Seat: &seat, Reason: "按默认分工"}}}})
	}
	h := readyTeam(t, api)
	tt := teamTester(h)
	showAgentSegment(h.a, tt, agentSegDivision)
	mustLabel(t, tt, "规则")
	if tt.HasText("最近分得不一样的单") || tt.HasText("任务0：订阅 AI 做 · 订阅 AI 检查") {
		t.Fatal(tt.Texts())
	}
}

func TestRuleOfferShots(t *testing.T) {
	h := readyTeam(t, divisionFixture())
	task := heyaapi.Task{ID: 42, RuleOffer: &heyaapi.RuleOffer{Kind: "写代码", Lane: "write", Seat: "codex", Label: "订阅 AI"}}
	tt := ui.NewTester(func(c *ui.Context) {
		ui.Column(c).Padding(24).Children(func() { h.a.taskTeam(c, task, h.a.state.Snapshot()) })
	}, 700, 160)
	for _, dark := range []bool{false, true} {
		tt.SetDark(dark)
		tt.Frame()
		question := mustFind(t, tt, "以后「写代码」这类活的写代码都交给 订阅 AI？")
		for _, name := range []string{"好", "不用"} {
			button, ok := tt.AccessByRole(ui.RoleButton, name)
			r := button.Bounds
			if !ok || r.H < 27 || r.Y+r.H/2 < question.Y || r.Y+r.H/2 > question.Y+question.H {
				t.Errorf("%q button %v, want height >= 27 and center aligned with question %v", name, r, question)
			}
		}
		if dir := os.Getenv("HEYA_SHOT"); dir != "" {
			saveShot(t, tt, filepath.Join(dir, "task-rule-offer"+map[bool]string{false: "-light", true: "-dark"}[dark]+".png"))
		}
	}
}

//: a rule may only name AIs that take handed-over work, and for 做这类活 only ones that can write.
func TestRuleSeatOff(t *testing.T) {
	lead, reader, worker := heyaapi.AIModel{Seat: "lead", CanWrite: true}, heyaapi.AIModel{Seat: "reader", Dispatchable: true}, heyaapi.AIModel{Seat: "worker", Dispatchable: true, CanWrite: true}
	for _, lane := range []string{"write", "review", "draft"} {
		if ruleSeatOff(lead, lane) == "" || ruleSeatOff(worker, lane) != "" || (ruleSeatOff(reader, lane) != "") != (lane == "write") {
			t.Fatalf("lane %s: lead %q reader %q worker %q", lane, ruleSeatOff(lead, lane), ruleSeatOff(reader, lane), ruleSeatOff(worker, lane))
		}
	}
	view := appstate.TeamView{AIs: &heyaapi.AIs{Sources: []heyaapi.AISource{{Models: []heyaapi.AIModel{lead, reader, worker}}}}}
	if got := ruleSeatsOff(view, "review", []string{"worker", "reader"}); got != "" {
		t.Fatalf("review order refused %q", got)
	}
	if got := ruleSeatsOff(view, "draft", []string{"worker", "gone"}); got != "gone" {
		t.Fatalf("an AI no longer listed passed: %q", got)
	}
	if got := ruleSeatsOff(view, "write", []string{"worker", "reader", "gone"}); got != "reader" {
		t.Fatalf("write order refused %q, want reader", got)
	}
}

//: heya without the small model can write no draft: the entry goes, and with no rules the section goes with it.
func TestRuleEntryHiddenWithoutSmallModel(t *testing.T) {
	for _, rules := range []bool{true, false} {
		api := divisionFixture()
		off := false
		api.teamData().policy.DraftOn = &off
		if !rules {
			api.teamData().policy.Rules = nil
		}
		h := readyTeam(t, api)
		tt := teamTester(h)
		if !rules {
			if hasLabel(tt, "看规则") || tt.HasText("规则") {
				t.Fatalf("没有规则可看时不该有规则分段：%v", tt.Texts())
			}
			return
		}
		showAgentSegment(h.a, tt, agentSegDivision)
		if tt.HasText("＋ 用一句话加规则") {
			t.Fatalf("有规则=%v：没有小模型还显示加规则入口", rules)
		}
		mustLabel(t, tt, "规则")
	}
}
