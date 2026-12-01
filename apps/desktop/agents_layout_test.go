package main

import (
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/locales"
)

func TestAgentsEffortOrderAndSave(t *testing.T) {
	model := heyaapi.AgentModel{Efforts: []string{"max", "high", "low", "xhigh", "medium"}}
	if got := agentEfforts(model); !reflect.DeepEqual(got, []string{"low", "medium", "high", "xhigh", "max"}) {
		t.Fatal(got)
	}
	api := agentsShotFixture()
	// Fable is not the account default; only its matching seat may change.
	modelID, effort := "claude-fable-5-2", "high"
	api.seats.Seats = append(api.seats.Seats, heyaapi.Seat{Name: "fable", Model: &modelID, Effort: &effort})
	api.teamData().ais.Sources[0].Models = append(api.teamData().ais.Sources[0].Models, heyaapi.AIModel{Seat: "fable"})
	h, tt := readyAgents(t, api)
	openAgentTool(t, h.a, tt, "Claude Code")
	mustClick(t, tt, "Fable 5.2 的默认强度")
	tt.Frame()
	mustClick(t, tt, "最高")
	h.waitUntil(t, "seat effort", func(s appstate.Snapshot) bool { return s.SeatSwitching == "" && len(api.switched()) == 1 })
	if got := api.switched(); !reflect.DeepEqual(got, []string{"model fable claude-fable-5-2 max"}) {
		t.Fatal(got)
	}
	api.agentsData().mu.Lock()
	defer api.agentsData().mu.Unlock()
	if len(api.agentsData().bodies) != 0 || api.agentsData().page.Agents[0].Accounts[0].Default != "opus@low" {
		t.Fatal("changed account defaults")
	}

}

func TestAgentsInactiveToolsExpandAndKeepOrder(t *testing.T) {
	no := false
	agents := []heyaapi.AgentRow{{ID: "off", Label: "Off", On: false}, {ID: "unknown", Label: "Unknown", On: true}, {ID: "missing", On: true, Installed: &no}, {ID: "live", On: true}}
	active, inactive := agentToolGroups(appstate.Snapshot{}, agents, time.UnixMilli(0))
	if len(active) != 2 || active[0].ID != "unknown" || active[1].ID != "live" || len(inactive) != 2 || inactive[0].ID != "off" {
		t.Fatal(active, inactive)
	}
	api := agentsFixture()
	api.agentsData().page.Agents[0].On = false
	h, tt := readyAgents(t, api)
	if hasLabel(tt, "详情 示例工具") {
		t.Fatal("disabled tool not collapsed")
	}
	mustClick(t, tt, "未启用 1 个")
	tt.Frame()
	openAgentTool(t, h.a, tt, "示例工具", true)
	mustLabel(t, tt, "示例账号")
}

func TestAgentsUsageIsAccountAndModelSpecific(t *testing.T) {
	p := heyaapi.AgentPick{Agent: "tool", Account: "one", Model: "m"}
	page := heyaapi.AgentsPage{Team: heyaapi.AgentTeam{Main: p, Hand: map[string]heyaapi.AgentLane{"check": {Primary: heyaapi.AgentAssignment{Pick: func() *heyaapi.AgentPick { copy := p; return &copy }()}}}}}
	model := "m"
	snap := appstate.Snapshot{Seats: []heyaapi.Seat{{Name: "own", Model: &model}, {Name: "other", Model: &model}}, SeatStatus: &heyaapi.SeatStatusResponse{Seats: []heyaapi.SeatStatus{{Name: "own", Working: 2}, {Name: "other", Working: 99}}}}
	source := heyaapi.AISource{Models: []heyaapi.AIModel{{Seat: "own"}, {Seat: "own"}}}
	got := agentUsage(&page, snap, p, &source)
	for _, part := range []string{"主聊天", "派单·查", "跑着 2 单"} {
		if !strings.Contains(got, part) {
			t.Fatal(got)
		}
	}
	p.Account = "two"
	if got := agentUsage(&page, appstate.Snapshot{}, p, nil); got != "" {
		t.Fatal(got)
	}
}

func TestAgentsLoginHintOnlyWhenSignedOut(t *testing.T) {
	h, _ := readyAgents(t, agentsFixture())
	yes, no := true, false
	for _, signed := range []*bool{nil, &yes, &no} {
		tt := ui.NewTester(func(c *ui.Context) { h.a.aiAccountNotes(c, heyaapi.Account{Kind: "claude", SignedIn: signed}) }, 600, 200)
		tt.Frame()
		if tt.HasText("在终端里登录") != (signed == &no) {
			t.Fatal(tt.Texts())
		}
	}
}

func TestAgentsResolvedAliasesOnlyMergeWithPresentTarget(t *testing.T) {
	models := []heyaapi.AgentModel{
		{ID: "opus", AliasOf: "concrete"}, {ID: "concrete"},
		{ID: "haiku"}, {ID: "missing", AliasOf: "absent"}, {ID: "self", AliasOf: "self"},
	}
	got := agentVisibleModels(models)
	if len(got) != 4 || got[0].ID != "concrete" || got[1].ID != "haiku" || got[2].ID != "missing" || got[3].ID != "self" {
		t.Fatal(got)
	}
	p := heyaapi.AgentPick{Agent: "claude", Account: "sub", Model: "concrete"}
	alias := p
	alias.Model = "opus"
	page := heyaapi.AgentsPage{Agents: []heyaapi.AgentRow{{ID: "claude", Accounts: []heyaapi.AgentAccount{{ID: "sub", Models: models}}}}, Team: heyaapi.AgentTeam{Main: alias}}
	if got := agentUsage(&page, appstate.Snapshot{}, p, nil); got != "主聊天" {
		t.Fatal(got)
	}
}

// Every model has a persistent trailing menu, even without a matching seat.
func TestAgentsModelMenusAreConsistent(t *testing.T) {
	h, _ := readyAgents(t, agentsShotFixture())
	view, snapshot := h.a.state.AgentsView(), h.a.state.Snapshot()
	agent := view.Page.Agents[0]
	for _, account := range agent.Accounts {
		source := agentSourceFor(snapshot.Team.AIs, agent, account)
		for _, model := range agentVisibleModels(account.Models) {
			t.Run(account.ID+"/"+model.ID, func(t *testing.T) {
				tt := ui.NewTester(func(c *ui.Context) {
					h.a.agentModelRow(c, view, snapshot, agent, account, model, source, true)
				}, 1000, 120)
				tt.Frame()
				info, ok := tt.Access(model.Label + " 的模型操作")
				wantDisabled := agentSeatFor(snapshot, source, model) == nil
				if !ok || info.Disabled != wantDisabled {
					t.Fatalf("menu: present=%v disabled=%v want disabled=%v; %q", ok, info.Disabled, wantDisabled, tt.Texts())
				}
				count := 0
				for _, text := range tt.Texts() {
					if text == "⋯" {
						count++
					}
				}
				if count != 1 {
					t.Fatalf("want one persistent menu: %q", tt.Texts())
				}
			})
		}
	}
}

func TestAgentsQuotaRequiresEveryEnabledAccount(t *testing.T) {
	now := time.Date(2026, 11, 17, 9, 0, 0, 0, time.FixedZone("WIB", 7*3600))
	past := now.Add(-time.Hour).UnixMilli()
	future := now.Add(time.Hour).UnixMilli()
	exact := now.UnixMilli()
	for _, tc := range []struct {
		name     string
		second   float64
		reset    *int64
		secondOn bool
		done     bool
	}{
		{"one exhausted", 20, nil, true, false}, {"all exhausted", 100, nil, true, true}, {"expired", 100, &past, true, false}, {"future", 100, &future, true, true}, {"reset now", 100, &exact, true, false}, {"paused excluded", 20, nil, false, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			agent := heyaapi.AgentRow{ID: "tool", On: true, Accounts: []heyaapi.AgentAccount{{ID: "one", On: true}, {ID: "two", On: tc.secondOn}}}
			snap := appstate.Snapshot{Team: appstate.TeamView{AIs: &heyaapi.AIs{Sources: []heyaapi.AISource{
				{ID: "tool/one", Quota: []heyaapi.QuotaWindow{{Used: 100, ResetsAt: tc.reset}}},
				{ID: "tool/two", Quota: []heyaapi.QuotaWindow{{Used: tc.second, ResetsAt: tc.reset}}},
			}}}}
			active, inactive := agentToolGroups(snap, []heyaapi.AgentRow{agent}, now)
			if (len(inactive) == 1) != tc.done || (len(active) == 1) == tc.done {
				t.Fatal(active, inactive)
			}
		})
	}
}

func TestAgentsAliasSwitchesUsageAndSeats(t *testing.T) {
	api := agentsShotFixture()
	// The main chat seat uses the alias rather than the concrete catalog id.
	aliasID := "opus"
	api.seats.Seats[len(api.seats.Seats)-1].Model = &aliasID
	h, tt := readyAgents(t, api)
	openAgentTool(t, h.a, tt, "Claude Code")
	mustLabel(t, tt, "主聊天")
	mustLabel(t, tt, "跑着 2 单")
	snap := h.a.state.Snapshot()
	view := h.a.state.AgentsView()
	account := view.Page.Agents[0].Accounts[0]
	seat := agentSeatFor(snap, agentSourceFor(snap.Team.AIs, view.Page.Agents[0], account), account.Models[0], account.Models)
	if seat == nil || seat.Name != "claude-opus" {
		t.Fatal(seat)
	}
	for _, on := range []bool{false, true} {
		mustClick(t, tt, "开关 Opus 5.5")
		waitAgents(t, h)
		tt.Frame()
		d := api.agentsData()
		d.mu.Lock()
		got := d.bodies[len(d.bodies)-1].Pauses
		d.mu.Unlock()
		want := []heyaapi.AgentPause{{Target: "model:claude-code/sub:claude-opus-5-5", Paused: !on}, {Target: "model:claude-code/sub:opus", Paused: !on}}
		if !reflect.DeepEqual(got, want) {
			t.Fatal(got, want)
		}
	}
	// Different switches must stay independently visible and independently attributed.
	account.Models[1].On = false
	if got := agentVisibleModels(account.Models); len(got) != len(account.Models) {
		t.Fatal(got)
	}
	page := *view.Page
	page.Agents = []heyaapi.AgentRow{{ID: "claude-code", Accounts: []heyaapi.AgentAccount{account}}}
	base := heyaapi.AgentPick{Agent: "claude-code", Account: "sub", Model: "claude-opus-5-5"}
	if got := agentUsage(&page, snap, base, agentSourceFor(snap.Team.AIs, view.Page.Agents[0], account)); got != "" {
		t.Fatal(got)
	}
}

func TestAgentsEffortDisabledWithoutSeatAndDuringSwitch(t *testing.T) {
	h, _ := readyAgents(t, agentsShotFixture())
	view, snap := h.a.state.AgentsView(), h.a.state.Snapshot()
	agent := view.Page.Agents[0]
	account := agent.Accounts[0]
	model := account.Models[2]
	for _, switching := range []bool{false, true} {
		snapshot := snap
		var seat *heyaapi.Seat
		if switching {
			snapshot.SeatSwitching = "other"
			seat = &heyaapi.Seat{Name: "fable"}
		}
		tt := ui.NewTester(func(c *ui.Context) { h.a.agentEffortMenu(c, view, snapshot, agent, account, model, seat, true) }, 300, 100)
		tt.Frame()
		info, ok := tt.Access("Fable 5.2 的默认强度")
		if !ok || !info.Disabled {
			t.Fatal(info)
		}
		if !switching {
			mustLabel(t, tt, "—")
		}
	}
}

// Missing seats prevent actions without dimming an enabled model's name.
func TestAgentsModelWithoutSeatStaysReadable(t *testing.T) {
	h, _ := readyAgents(t, agentsShotFixture())
	view, snapshot := h.a.state.AgentsView(), h.a.state.Snapshot()
	agent := view.Page.Agents[0]
	account := agent.Accounts[0]
	source := agentSourceFor(snapshot.Team.AIs, agent, account)
	for _, model := range account.Models[2:] {
		t.Run(model.ID, func(t *testing.T) {
			tt := ui.NewTester(func(c *ui.Context) { h.a.agentModelRow(c, view, snapshot, agent, account, model, source, true) }, 1000, 120)
			tt.Frame()
			info, ok := tt.Access("打开 " + model.Label + " 的操作")
			if !ok || info.Disabled {
				t.Fatalf("name inherits disabled color: %+v", info)
			}
			if info.Description != "没有座位用这个模型" {
				t.Fatal(info.Description)
			}
			mustLabel(t, tt, model.Label)
			mustLabel(t, tt, "—")
			mustClick(t, tt, "打开 "+model.Label+" 的操作")
			if hasLabel(tt, "用作聊天 "+model.Label) || hasLabel(tt, "新建任务 "+model.Label) {
				t.Fatal("model without seat opened actions")
			}
		})
	}
}

func TestAgentsAccountLoginBadgeOnlyWhenKnown(t *testing.T) {
	yes, no := true, false
	for _, tc := range []struct {
		name string
		tool *bool
		old  *heyaapi.Account
		want string
	}{
		{name: "unknown"},
		{name: "account unknown", tool: &yes, old: &heyaapi.Account{}},
		{name: "tool signed in", tool: &yes, want: "已登录"},
		{name: "tool signed out", tool: &no, want: "未登录"},
		{name: "account signed in", old: &heyaapi.Account{SignedIn: &yes}, want: "已登录"},
		{name: "account signed out overrides tool", tool: &yes, old: &heyaapi.Account{SignedIn: &no}, want: "未登录"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			h, _ := readyAgents(t, agentsFixture())
			view, snap := h.a.state.AgentsView(), h.a.state.Snapshot()
			agent := view.Page.Agents[0]
			agent.SignedIn = tc.tool
			tt := ui.NewTester(func(c *ui.Context) {
				h.a.agentAccountCard(c, view, snap, h.a.state.AccountsView(), agent, agent.Accounts[0], tc.old, nil, false)
			}, 1000, 600)
			tt.Frame()
			for _, label := range []string{"未核实", "已登录", "未登录"} {
				if hasLabel(tt, label) != (label == tc.want) {
					t.Fatalf("login badge %q want %q: %v", label, tc.want, tt.Texts())
				}
			}
		})
	}
}

func TestAgentsDefaultAliasSummary(t *testing.T) {
	for _, tc := range []struct{ name, target, want string }{
		{"resolved", "concrete", "Opus 5.5"},
		{"missing target", "missing", "opus"},
		{"ordinary model", "", "opus"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			agent := heyaapi.AgentRow{ID: "claude-code", Accounts: []heyaapi.AgentAccount{{ID: "sub", Label: "订阅", Default: "opus@low", Models: []heyaapi.AgentModel{
				{ID: "opus", Label: "opus", AliasOf: tc.target}, {ID: "concrete", Label: "Opus 5.5"},
			}}}}
			if got := agentDefaultModel(agent); got != tc.want {
				t.Fatal(got)
			}
			if got := agentSummary(agent); !strings.Contains(got, "默认 "+tc.want) {
				t.Fatal(got)
			}
		})
	}
}

// A pick heya sent no label for is said by the page's names, not its IDs
// ( 细节普查: 「claude-code · sub · opus」).
func TestAgentPickNamesWithoutLabel(t *testing.T) {
	page := heyaapi.AgentsPage{Agents: []heyaapi.AgentRow{{ID: "claude-code", Label: "Claude Code", Accounts: []heyaapi.AgentAccount{
		{ID: "sub", Label: "Claude 订阅", Models: []heyaapi.AgentModel{{ID: "opus", Label: "opus"}, {ID: "claude-sonnet-5-5"}}},
	}}}}
	for pick, want := range map[heyaapi.AgentPick]string{
		{Agent: "claude-code", Account: "sub", Model: "opus", Effort: "low"}: "Claude Code · Claude 订阅 · Opus · 低",
		{Agent: "claude-code", Account: "sub", Model: "claude-sonnet-5-5"}:   "Claude Code · Claude 订阅 · Sonnet 5.5",
		{Agent: "gone", Account: "x", Model: "mystery-1"}:                    "gone · x · mystery-1",
	} {
		if got := agentPickLabel(page, pick); got != want {
			t.Errorf("%+v: %q, want %q", pick, got, want)
		}
	}
}

// agentUsage is the model row's usage as one line, as the row shows it.
func agentUsage(page *heyaapi.AgentsPage, snapshot appstate.Snapshot, base heyaapi.AgentPick, source *heyaapi.AISource) string {
	parts, count := agentUsageParts(page, snapshot, base, source)
	if count > 0 {
		parts = append(parts, locales.AgentsRunningCount(count))
	}
	return strings.Join(parts, " · ")
}
