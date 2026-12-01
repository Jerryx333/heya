package main

import (
	"context"
	"encoding/json"
	"github.com/egoist/mygo/ui"
	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/locales"
	"reflect"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

type fakeAgents struct {
	mu             sync.Mutex
	page           heyaapi.AgentsPage
	getErr, putErr error
	reads          int
	bodies         []heyaapi.AgentsChange
}

var agentsOf sync.Map

func (f *testAPI) agentsData() *fakeAgents {
	d, _ := agentsOf.LoadOrStore(f, &fakeAgents{getErr: &heyaapi.Error{Status: 404}})
	return d.(*fakeAgents)
}
func (f *testAPI) Agents(context.Context) (heyaapi.AgentsPage, error) {
	d := f.agentsData()
	d.mu.Lock()
	defer d.mu.Unlock()
	d.reads++
	b, _ := json.Marshal(d.page)
	var page heyaapi.AgentsPage
	_ = json.Unmarshal(b, &page)
	return page, d.getErr
}
func (f *testAPI) ChangeAgents(_ context.Context, change heyaapi.AgentsChange) (heyaapi.AgentsPage, error) {
	d := f.agentsData()
	d.mu.Lock()
	defer d.mu.Unlock()
	d.bodies = append(d.bodies, change)
	if d.putErr != nil {
		return heyaapi.AgentsPage{}, d.putErr
	}
	if change.Main != nil {
		d.page.Team.Main = *change.Main
	}
	for lane, plan := range change.Lanes {
		d.page.Team.Hand[lane] = plan
	}
	if change.MainBackups != nil {
		d.page.Team.MainBackups = *change.MainBackups
	}

	for _, pick := range change.Defaults {
		for i := range d.page.Agents {
			agent := &d.page.Agents[i]
			for j := range agent.Accounts {
				account := &agent.Accounts[j]
				if agent.ID == pick.Agent && account.ID == pick.Account {
					account.Default = pick.ModelKey()
				}
			}
		}
	}
	f.applyAgentPauses(&d.page, change.Pauses)
	d.page.Rev = "returned-revision"
	d.page.Team.Rev = d.page.Rev
	// Another part of the returned page must be replaced too.
	d.page.Agents[0].Label = "服务端工具"
	return d.page, nil
}

// applyAgentPauses mirrors the backend's catalog pause (src/agents/roster.ts):
// a tool or account pause pauses its source, which stops the source's seats in
// /api/seats/status. It only applies where the fake has the same
// 「agent/account」 source the active catalog lists; a page no source backs is
// left as a test wrote it.
func (f *testAPI) applyAgentPauses(page *heyaapi.AgentsPage, pauses []heyaapi.AgentPause) {
	td := f.teamData()
	td.mu.Lock()
	defer td.mu.Unlock()
	if td.ais == nil {
		return
	}
	for i := range page.Agents {
		agent := &page.Agents[i]
		for j := range agent.Accounts {
			account := &agent.Accounts[j]
			sourceID := agent.ID + "/" + account.ID
			var source *heyaapi.AISource
			for k := range td.ais.Sources {
				if td.ais.Sources[k].ID == sourceID {
					source = &td.ais.Sources[k]
					break
				}
			}
			if source == nil {
				continue
			}
			for _, change := range pauses {
				switch {
				case change.Target == "agent:"+agent.ID:
					agent.On = !change.Paused
					source.Paused = change.Paused
					f.pauseSourceSeats(source, change.Paused)
					for m := range account.Models {
						account.Models[m].On = !change.Paused
					}
				case change.Target == "account:"+sourceID:
					account.On = !change.Paused
					source.Paused = change.Paused
					f.pauseSourceSeats(source, change.Paused)
					for m := range account.Models {
						account.Models[m].On = !change.Paused
					}
				case strings.HasPrefix(change.Target, "model:"+sourceID+":"):
					key := strings.TrimPrefix(change.Target, "model:"+sourceID+":")
					base := strings.SplitN(key, "@", 2)[0]
					for m := range account.Models {
						if (heyaapi.AgentPick{Model: account.Models[m].ID}).ModelKey() == base {
							account.Models[m].On = !change.Paused
						}
					}
				}
			}
		}
	}
}

func (f *testAPI) pauseSourceSeats(source *heyaapi.AISource, paused bool) {
	f.mu.Lock()
	defer f.mu.Unlock()
	for _, model := range source.Models {
		for i := range f.seatStatus.Seats {
			if f.seatStatus.Seats[i].Name == model.Seat {
				f.seatStatus.Seats[i].Disabled = paused
			}
		}
	}
}
func agentsFixture() *testAPI {
	api := divisionFixture()
	pick := heyaapi.AgentPick{Agent: "codex", Account: "sub", Model: "model", Effort: "high"}
	low := pick
	low.Effort = "low"
	other := heyaapi.AgentPick{Agent: "other", Account: "free", Model: "lookup"}
	d := api.agentsData()
	d.getErr = nil
	d.page = heyaapi.AgentsPage{
		Rev: "0123456789abcdef",
		Team: heyaapi.AgentTeam{Rev: "0123456789abcdef", Main: pick, Hand: map[string]heyaapi.AgentLane{
			"change":   {Primary: heyaapi.AgentAssignment{Kind: "pick", Pick: &pick}, Backups: []heyaapi.AgentPick{other, low}},
			"check":    {Primary: heyaapi.AgentAssignment{Kind: "pick", Pick: &other}, Backups: []heyaapi.AgentPick{}},
			"research": {Primary: heyaapi.AgentAssignment{Kind: "self"}, Backups: []heyaapi.AgentPick{}},
		}},
		Agents: []heyaapi.AgentRow{
			{ID: "codex", Label: "示例工具", On: true, Accounts: []heyaapi.AgentAccount{
				{ID: "sub", Credential: "sub", Label: "示例账号", On: true, Private: true, Trusted: true, Cost: "subscription", Default: "model@high", Models: []heyaapi.AgentModel{
					{ID: "model", Label: "示例模型", On: true, DefaultEffort: "high", Efforts: []string{"low", "high", "max"}, PausedPicks: []string{"codex/sub:model@max"}},
					{ID: "paused", Label: "暂停模型", On: false, Efforts: []string{"low", "high"}, PausedPicks: []string{"codex/sub:paused@high"}},
				}},
			}},
			{ID: "other", Label: "资料工具", On: true, Accounts: []heyaapi.AgentAccount{{ID: "free", Label: "免费账号", Cost: "free", On: true, Default: "lookup", Models: []heyaapi.AgentModel{{ID: "lookup", Label: "资料模型", On: true}}}}},
		},
		Labels: map[string]string{"codex/sub:model": "接口工具 · 接口账号 · 接口模型", "other/free:lookup": "资料工具 · 免费账号 · 资料模型"},
	}
	signedIn := true
	api.accounts().list = heyaapi.AccountsResponse{Accounts: []heyaapi.Account{{Name: "sub", Kind: "chatgpt", Label: "示例账号", SignedIn: &signedIn, Seats: []heyaapi.AccountSeat{{Name: "codex/sub", Label: "示例账号"}}}}}
	return api
}
func readyAgents(t *testing.T, api *testAPI) (*testApp, *ui.Tester) {
	t.Helper()
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.a.state.RefreshAgents(context.Background())
	h.a.state.RefreshAccounts(context.Background())
	h.a.aiManaging = true
	tt := ui.NewTester(func(c *ui.Context) {
		ui.Column(c).Fill().Children(func() { h.a.aiTab(c, h.a.state.Snapshot(), 900) })
	}, 900, 1400)
	// The AI page opens on 供应商; these tests start on Agent.
	mustClick(t, tt, locales.AgentsSegSwitchLabel(locales.SettingsNavAgents()))
	tt.Frame()
	return h, tt
}

// pickSteps3 clicks through a three-step menu: the maker, the model,
// the tier, as many as are given.
func pickSteps3(t *testing.T, tt *ui.Tester, steps ...string) {
	t.Helper()
	for _, step := range steps {
		mustClick(t, tt, step)
		tt.Frame()
	}
}

// showAgentSegment draws the Agent page on one of its segments.
func showAgentSegment(a *App, tt *ui.Tester, segment string) {
	a.agentsSeg = segment
	a.aiManaging = segment != agentSegDivision && segment != agentSegRules
	tt.Frame()
}

// openAgentTool opens a tool's details from the tools list.
func openAgentTool(t *testing.T, a *App, tt *ui.Tester, name string, wantInactive ...bool) {
	a.aiManaging = true
	a.agentsSeg = agentSegAgents
	tt.Frame()
	t.Helper()
	a.agentsSeg, a.agentsTool = agentSegAgents, ""
	view := a.state.AgentsView()
	active, inactive := agentToolGroups(a.state.Snapshot(), view.Page.Agents, a.now())
	expected := len(wantInactive) > 0 && wantInactive[0]
	found := false
	for _, group := range []struct {
		rows     []heyaapi.AgentRow
		inactive bool
	}{{active, false}, {inactive, true}} {
		for _, tool := range group.rows {
			if tool.Label == name {
				found = true
				if group.inactive != expected {
					t.Fatalf("%s inactive=%v, want %v", name, group.inactive, expected)
				}
			}
		}
	}
	if !found {
		t.Fatalf("tool missing: %s", name)
	}
	tt.Frame()
	mustLabel(t, tt, "详情 "+name)
	mustClick(t, tt, name)
	tt.Frame()
}

func waitAgents(t *testing.T, h *testApp) {
	t.Helper()
	h.waitUntil(t, "Agent 保存", func(appstate.Snapshot) bool { return !h.a.state.AgentsView().Busy })
}
func TestAgentsPage(t *testing.T) {
	h, tt := readyAgents(t, agentsFixture())
	// The tools are one list, one row each: the name, the accounts and the default model.
	for _, label := range []string{"工具", "示例工具", "资料工具", "示例账号 · 默认 示例模型", "免费账号 · 默认 资料模型", "＋ 添加账号"} {
		mustLabel(t, tt, label)
	}
	if hasLabel(tt, "示例账号 的操作") {
		t.Fatal("account should start folded")
	}
	// Unknown installation and sign-in are left out rather than shown as 未核实.
	if strings.Contains(strings.Join(tt.Texts(), " "), "未核实") {
		t.Fatal(tt.Texts())
	}
	showAgentSegment(h.a, tt, agentSegDivision)
	for _, label := range []string{"分工", "主 Agent", "改东西", "做完把关", "查资料", "主 Agent 自己做", "备用 2 个", "通用规则"} {
		mustLabel(t, tt, label)
	}
	showAgentSegment(h.a, tt, agentSegDivision)
	mustLabel(t, tt, "规则")
	openAgentTool(t, h.a, tt, "示例工具")
	for _, label := range []string{"示例账号", "示例模型", "暂停模型", "—"} {
		if !tt.HasText(label) {
			t.Fatalf("missing %q: %v", label, tt.Texts())
		}
	}
	mustClick(t, tt, "示例账号 的操作")
	tt.Frame()
	for _, label := range []string{"改名 示例账号", "重新登录 示例账号", "删除 示例账号"} {
		if !tt.HasText(label) {
			t.Fatalf("missing %q: %v", label, tt.Texts())
		}
	}
	showAgentSegment(h.a, tt, agentSegDivision)
	mustClick(t, tt, "更换改东西首选")
	tt.Frame()
	// Maker → model → tier: a paused tier is not offered, a paused model is grey.
	for _, label := range []string{"全部", "思考深度", "OpenAI", "示例模型", "低", "高"} {
		mustLabel(t, tt, label)
	}
	if hasLabel(tt, "最高") || tt.HasText("codex · sub · paused") {
		t.Fatal("paused pick in menu")
	}
	*h.a.agentMenu("primary:change") = false
	h.a.state.RefreshTeam(context.Background())
}

//: the page has segments, the one chosen last is remembered, and a tool
// opens its details in place of the list under ‹ Agent.
func TestAgentsSegmentsAndToolDrilldown(t *testing.T) {
	api := agentsFixture()
	h, tt := readyAgents(t, api)
	// One row per tool.
	rows := 0
	for _, text := range tt.Texts() {
		if text == "示例工具" || text == "资料工具" {
			rows++
		}
	}
	if rows != 2 {
		t.Fatalf("tools should be one row each: %v", tt.Texts())
	}
	openAgentTool(t, h.a, tt, "示例工具")
	mustLabel(t, tt, "‹ Agent")
	mustLabel(t, tt, "示例账号")
	if hasLabel(tt, "详情 资料工具") {
		t.Fatalf("the list stays behind the details: %v", tt.Texts())
	}
	mustClick(t, tt, "‹ Agent")
	tt.Frame()
	mustLabel(t, tt, "详情 资料工具")

	// The segment chosen last is kept, also across the other settings pages.
	tt = ui.NewTester(h.a.settingsView, 900, 1400)
	h.a.settingsTab = tabAIs
	showAgentSegment(h.a, tt, agentSegDivision)
	mustLabel(t, tt, "规则")
	h.a.settingsTab = tabDevices
	tt.Frame()
	h.a.settingsTab = tabAIs
	tt.Frame()
	mustLabel(t, tt, "规则")
	showAgentSegment(h.a, tt, agentSegAgents)
	mustLabel(t, tt, "工具")

	// Without the small model, no rules and no pick gone another way, the rules
	// segment has nothing to say and is not drawn.
	empty := agentsFixture()
	off := false
	empty.teamData().policy.DraftOn = &off
	empty.teamData().policy.Rules = nil
	empty.teamData().policy.Recent = nil
	emptyH, _ := readyAgents(t, empty)
	emptyTester := ui.NewTester(emptyH.a.settingsView, 900, 1400)
	emptyH.a.settingsTab = tabAIs
	emptyTester.Frame()
	if hasLabel(emptyTester, "看规则") || emptyTester.HasText("规则") {
		t.Fatalf("no rules, no segment: %v", emptyTester.Texts())
	}
	mustLabel(t, emptyTester, "分工")
}

//: ＋ 添加账号 unfolds the add panel over the list, and folds it again.
func TestAgentsAddPanelOpensAndCloses(t *testing.T) {
	_, tt := readyAgents(t, agentsFixture())
	// The grey line under the tools speaks of an Anthropic API 密钥: the panel's own item is the exact label.
	if tt.HasText("ChatGPT 订阅") || hasLabel(tt, "API 密钥") {
		t.Fatalf("the add panel starts folded: %v", tt.Texts())
	}
	mustClick(t, tt, "＋ 添加账号")
	tt.Frame()
	for _, label := range []string{"ChatGPT 订阅", "Claude 订阅", "API 密钥"} {
		mustLabel(t, tt, label)
	}
	mustClick(t, tt, "＋ 添加账号")
	tt.Frame()
	if tt.HasText("ChatGPT 订阅") || hasLabel(tt, "API 密钥") {
		t.Fatalf("the add panel did not fold: %v", tt.Texts())
	}
}

//: a model row's ⋯ menu keeps the seat's chat and new-task actions,
// which used to be buttons on the row.
func TestAgentsModelMenuChatAndNewTask(t *testing.T) {
	api := seatsAPI()
	api.seats.Seats[1].CanMain, api.seats.Seats[1].CanLead = true, true
	api.seats.Main = nil
	fillAgentsFromLegacy(api)
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.a.state.RefreshAgents(context.Background())
	h.waitUntil(t, "座位状态", func(s appstate.Snapshot) bool {
		return s.SeatStatus != nil && len(s.Seats) > 0 && h.a.state.AgentsView().Page != nil
	})
	h.a.settingsTab = tabAIs
	h.a.selectSettings()
	tt := h.settings(t)
	tt.Frame()
	openAgentTool(t, h.a, tt, "Codex · gpt-6.1-sol")
	mustClick(t, tt, "打开 Codex · gpt-6.1-sol 的操作")
	tt.Frame()
	if hasLabel(tt, "换模型 Codex · gpt-6.1-sol") {
		t.Fatal("模型行菜单里不该再有换模型")
	}
	mustClick(t, tt, "用作聊天 Codex · gpt-6.1-sol")
	h.waitUntil(t, "用作聊天", func(s appstate.Snapshot) bool {
		api.mu.Lock()
		defer api.mu.Unlock()
		return len(api.sendCalls) == 1
	})
	api.mu.Lock()
	sent := api.sendCalls[0].Text
	api.mu.Unlock()
	if sent != "/seat codex" || h.a.sel != selChat {
		t.Fatalf("聊天命令或页面不对：%s %s", sent, h.a.sel)
	}
	openAgentTool(t, h.a, tt, "Codex · gpt-6.1-sol")
	mustClick(t, tt, "Codex · gpt-6.1-sol 的模型操作")
	tt.Frame()
	mustClick(t, tt, "新建任务 Codex · gpt-6.1-sol")
	if h.a.sel != selNew || h.a.newSeat != "codex" {
		t.Fatalf("新任务没有预选座位：%s %s", h.a.sel, h.a.newSeat)
	}
}

//: a tool's list line says what is surely wrong with it, and a default
// model nobody named reads 未核实 rather than guessed.
func TestAgentRowProblemsAndDefaultModel(t *testing.T) {
	no := false
	agent := heyaapi.AgentRow{ID: "codex", Label: "Codex", On: false, Installed: &no, SignedIn: &no,
		Accounts: []heyaapi.AgentAccount{{ID: "sub", On: true, Models: []heyaapi.AgentModel{{ID: "model", Label: "示例模型"}}}}}
	if got := agentDefaultModel(agent); got != "未核实" {
		t.Fatalf("no default reads %q", got)
	}
	snapshot := appstate.Snapshot{Team: appstate.TeamView{AIs: &heyaapi.AIs{Sources: []heyaapi.AISource{
		{ID: "codex/sub", Kind: "account", Quota: []heyaapi.QuotaWindow{{Window: "week", Used: 100}}},
	}}}}
	want := []string{"未安装", "未登录", "已暂停", "所有启用账号额度用完"}
	if got := agentProblems(snapshot, agent, time.UnixMilli(0)); !reflect.DeepEqual(got, want) {
		t.Fatalf("problems %v, want %v", got, want)
	}
	// An answer that does not say is not written as a problem.
	quiet := heyaapi.AgentRow{ID: "codex", On: true, Accounts: []heyaapi.AgentAccount{{ID: "sub", Default: "model", Models: []heyaapi.AgentModel{{ID: "model", Label: "示例模型"}}}}}
	if got := agentProblems(appstate.Snapshot{}, quiet, time.UnixMilli(0)); len(got) != 0 {
		t.Fatalf("unknown facts became problems: %v", got)
	}
	if got := agentDefaultModel(quiet); got != "示例模型" {
		t.Fatalf("default model reads %q", got)
	}
}

//: a model is one row, its tiers on one smaller line (a paused tier just greys there), and the
// tool, account and model switches each write their own pause change.
func TestAgentsDetailRowsAndSwitches(t *testing.T) {
	api := agentsFixture()
	h, tt := readyAgents(t, api)
	openAgentTool(t, h.a, tt, "示例工具")
	rows := 0
	for _, text := range tt.Texts() {
		if text == "示例模型" {
			rows++
		}
	}
	if rows != 1 {
		t.Fatalf("示例模型 should be one row: %v", tt.Texts())
	}
	for _, old := range []string{"示例模型 · 低", "示例模型 · 高", "示例模型 · 最高"} {
		if tt.HasText(old) {
			t.Fatalf("model still split per tier: %q", old)
		}
	}
	mustLabel(t, tt, "—")
	if hasLabel(tt, "高") || hasLabel(tt, "低") || hasLabel(tt, "最高") || hasLabel(tt, "空闲") {
		t.Fatal("closed row lists tiers or idle")
	}
	info, ok := tt.Access("示例模型 的默认强度")
	if !ok || !info.Disabled {
		t.Fatal("no seat must disable effort")
	}

	click := func(label string) heyaapi.AgentsChange {
		t.Helper()
		mustClick(t, tt, label)
		waitAgents(t, h)
		tt.Frame()
		d := api.agentsData()
		d.mu.Lock()
		defer d.mu.Unlock()
		return d.bodies[len(d.bodies)-1]
	}
	if got := click("开关 示例工具"); !reflect.DeepEqual(got.Pauses, []heyaapi.AgentPause{{Target: "agent:codex", Paused: true}}) {
		t.Fatalf("tool switch: %#v", got)
	}
	if got := click("开关 示例账号"); !reflect.DeepEqual(got.Pauses, []heyaapi.AgentPause{{Target: "account:codex/sub", Paused: true}}) {
		t.Fatalf("account switch: %#v", got)
	}
	if got := click("开关 示例模型"); !reflect.DeepEqual(got.Pauses, []heyaapi.AgentPause{{Target: "model:codex/sub:model", Paused: true}}) {
		t.Fatalf("model switch: %#v", got)
	}
	// Turning a paused model back on clears its whole-model and each tier pause under it.
	if got := click("开关 暂停模型"); !reflect.DeepEqual(got.Pauses, []heyaapi.AgentPause{
		{Target: "model:codex/sub:paused", Paused: false},
		{Target: "model:codex/sub:paused@high", Paused: false},
	}) {
		t.Fatalf("model switch on: %#v", got)
	}
}

//: with a tool off its accounts are disabled; with an account off its models are disabled.
// Each switch still lets its own owner turn it back on.
func TestAgentsToolAndAccountDisableTheirChildren(t *testing.T) {
	for _, off := range []string{"tool", "account"} {
		t.Run(off, func(t *testing.T) {
			api := agentsFixture()
			d := api.agentsData()
			d.mu.Lock()
			if off == "tool" {
				d.page.Agents[0].On = false
			} else {
				d.page.Agents[0].Accounts[0].On = false
			}
			d.mu.Unlock()
			h, tt := readyAgents(t, api)
			if off == "tool" {
				mustClick(t, tt, "未启用 1 个")
				tt.Frame()
			}
			openAgentTool(t, h.a, tt, "示例工具", off == "tool")
			states := map[string]bool{}
			for _, label := range []string{"开关 示例账号", "开关 示例模型"} {
				info, ok := tt.Access(label)
				if !ok {
					t.Fatalf("missing %q: %v", label, tt.Texts())
				}
				states[label] = info.Disabled
			}
			if !states["开关 示例模型"] {
				t.Fatalf("%s off should disable its children: %v", off, states)
			}
			if off == "tool" && !states["开关 示例账号"] {
				t.Fatalf("tool off should disable its accounts: %v", states)
			}
			if off == "account" && states["开关 示例账号"] {
				t.Fatalf("an account's own switch stays usable: %v", states)
			}
		})
	}
}

func TestAgentsPrimarySendsOnlyChangedLane(t *testing.T) {
	api := agentsFixture()
	h, tt := readyAgents(t, api)
	showAgentSegment(h.a, tt, agentSegDivision)
	mustClick(t, tt, "更换改东西首选")
	tt.Frame()
	pickSteps3(t, tt, "示例模型", "低")
	waitAgents(t, h)
	tt.Frame()
	d := api.agentsData()
	d.mu.Lock()
	defer d.mu.Unlock()
	if len(d.bodies) != 1 {
		t.Fatal(d.bodies)
	}
	body := d.bodies[0]
	if body.Rev != "0123456789abcdef" || body.Main != nil || len(body.Lanes) != 1 || body.Lanes["change"].Primary.Pick.Effort != "low" || len(body.Lanes["change"].Backups) != 1 {
		t.Fatal(body)
	}
	showAgentSegment(h.a, tt, agentSegAgents)
	mustLabel(t, tt, "服务端工具")
	if h.a.state.AgentsView().Page.Rev != "returned-revision" {
		t.Fatal("did not replace returned page")
	}
}
func TestAgentsMainAndSelf(t *testing.T) {
	api := agentsFixture()
	h, tt := readyAgents(t, api)
	showAgentSegment(h.a, tt, agentSegDivision)
	mustClick(t, tt, "更换主 Agent首选")
	tt.Frame()
	pickSteps3(t, tt, "示例模型", "低")
	waitAgents(t, h)
	tt.Frame()
	mustClick(t, tt, "更换改东西首选")
	tt.Frame()
	mustClick(t, tt, "选择 主 Agent 自己做")
	waitAgents(t, h)
	d := api.agentsData()
	d.mu.Lock()
	defer d.mu.Unlock()
	if len(d.bodies) != 2 || d.bodies[0].Main == nil || d.bodies[0].Lanes != nil || d.bodies[1].Rev != "returned-revision" {
		t.Fatal(d.bodies)
	}
	plan := d.bodies[1].Lanes["change"]
	if plan.Primary.Kind != "self" || plan.Primary.Pick != nil || plan.Backups == nil || len(plan.Backups) != 0 {
		t.Fatal(plan)
	}
}
func TestAgentsBackupsOrderRemoveAdd(t *testing.T) {
	api := agentsFixture()
	h, tt := readyAgents(t, api)
	showAgentSegment(h.a, tt, agentSegDivision)
	// Dragged up a row, then moved down by its right-click menu, then deleted (: no arrows).
	dragBackup(t, tt, backupName(t, h.a, "change", 1), -1)
	waitAgents(t, h)
	tt.Frame()
	moveBackupByMenu(t, tt, backupName(t, h.a, "change", 0), "改东西备用 1：下移")
	waitAgents(t, h)
	tt.Frame()
	mustClick(t, tt, "改东西备用 1：删除")
	waitAgents(t, h)
	tt.Frame()
	// Every lane that takes backups says 添加备用: open this lane's menu itself.
	openBackupMenu(h.a, tt, "change")
	pickSteps3(t, tt, "其他", "资料模型")
	waitAgents(t, h)
	d := api.agentsData()
	d.mu.Lock()
	defer d.mu.Unlock()
	if len(d.bodies) != 4 {
		t.Fatal(d.bodies)
	}
	for _, body := range d.bodies {
		if body.Main != nil || len(body.Lanes) != 1 {
			t.Fatal(body)
		}
	}
	got := d.bodies[3].Lanes["change"].Backups
	if len(got) != 2 || got[0].Effort != "low" || got[1].Agent != "other" {
		t.Fatal(got)
	}
}
func TestAgentsConflictAndValidation(t *testing.T) {
	for _, status := range []int{409, 422, 400} {
		t.Run(strconv.Itoa(status), func(t *testing.T) {
			api := agentsFixture()
			h, tt := readyAgents(t, api)
			showAgentSegment(h.a, tt, agentSegDivision)
			d := api.agentsData()
			d.mu.Lock()
			reads := d.reads
			before := h.a.state.AgentsView().Page
			d.putErr = &heyaapi.Error{Status: status, Code: "后台原文：这个组合还不能选"}
			d.page.Rev = "elsewhere"
			d.mu.Unlock()
			mustClick(t, tt, "更换改东西首选")
			tt.Frame()
			pickSteps3(t, tt, "示例模型", "低")
			waitAgents(t, h)
			tt.Frame()
			d.mu.Lock()
			defer d.mu.Unlock()
			view := h.a.state.AgentsView()
			if len(d.bodies) != 1 {
				t.Fatal("retried write")
			}
			if status == 409 {
				if d.reads != reads+1 || view.Page.Rev != "elsewhere" {
					t.Fatal("no conflict refresh")
				}
				mustLabel(t, tt, "别处刚改过，已刷新，请再改一次")
			} else {
				if d.reads != reads || !reflect.DeepEqual(view.Page, before) {
					t.Fatal("validation error changed page")
				}
				mustLabel(t, tt, "后台原文") // an errorRow: its title, then the words
				mustLabel(t, tt, "这个组合还不能选")
			}
		})
	}
}
func TestAgents404(t *testing.T) {
	api := agentsFixture()
	api.agentsData().getErr = &heyaapi.Error{Status: 404}
	_, tt := readyAgents(t, api)
	mustLabel(t, tt, "后台版本太旧，先更新 Heya 后台")
	if tt.HasText("主 Agent") {
		t.Fatal("stale page")
	}
}

// A failed or old Agent answer takes only what it carries: adding an account,
// the division lanes, the rules, the pool and the hand-over switch come
// from other answers and stay.
func TestAgentsReadFailureKeepsIndependentEntries(t *testing.T) {
	for _, status := range []int{404, 503} {
		t.Run(strconv.Itoa(status), func(t *testing.T) {
			api := agentsFixture()
			api.agentsData().getErr = &heyaapi.Error{Status: status}
			h, _ := readyAgents(t, api)
			h.xhz.mu.Lock()
			h.xhz.status = `{"mode":"home","host":"mac-a","port":8329,"healthy":true,"accounts":2,"syncedAt":""}`
			h.xhz.mu.Unlock()
			h.a.state.RefreshXhzPool(context.Background())
			h.waitUntil(t, "读到账号池", func(s appstate.Snapshot) bool { return s.XhzPool.Status != nil })
			// Taller than the usual frame: the independent sections together run
			// past it.
			// The whole AI page: the rules are a card at the foot of 分工.
			tt := ui.NewTester(func(c *ui.Context) {
				ui.Column(c).Fill().Children(func() { h.a.aiTab(c, h.a.state.Snapshot(), 900) })
			}, 900, 2600)
			tt.Frame()
			for _, label := range []string{"＋ 添加账号", "小浣熊账号池"} {
				mustLabel(t, tt, label)
			}
			showAgentSegment(h.a, tt, agentSegDivision)
			for _, label := range []string{"通用规则", "转活开关"} {
				mustLabel(t, tt, label)
			}
			// The rules are under 分工 now, whose note says 「主 Agent」 too:
			// the lane's own row is what must not be drawn.
			mustLabel(t, tt, "规则")
			if hasLabel(tt, "主 Agent") {
				t.Fatalf("status %d drew the Agent page: %q", status, tt.Texts())
			}
		})
	}
}

func TestAgentsSingleToolAndSettingsEntry(t *testing.T) {
	api := agentsFixture()
	d := api.agentsData()
	d.page.Agents = d.page.Agents[:1]
	for _, lane := range []string{"change", "check", "research"} {
		d.page.Team.Hand[lane] = heyaapi.AgentLane{Primary: heyaapi.AgentAssignment{Kind: "self"}, Backups: []heyaapi.AgentPick{}}
	}
	h, _ := readyAgents(t, api)
	h.a.selectSettings()
	h.a.settingsTab = tabAIs
	tt := ui.NewTester(h.a.settingsView, 900, 1000)
	mustClick(t, tt, "看Agent") // 供应商 is the AI page's first segment now
	tt.Frame()
	mustLabel(t, tt, "示例工具")
	if tt.HasText("资料工具") {
		t.Fatal(tt.Texts())
	}
	showAgentSegment(h.a, tt, agentSegDivision)
	for _, label := range []string{"主 Agent", "改东西", "做完把关", "查资料"} {
		mustLabel(t, tt, label)
	}
}
func TestAgentsRefreshFromTeamAndFailedConflictRead(t *testing.T) {
	api := agentsFixture()
	h, _ := readyAgents(t, api)
	d := api.agentsData()
	d.mu.Lock()
	reads := d.reads
	d.page.Rev = "other-device"
	d.mu.Unlock()
	h.a.state.RefreshTeam(context.Background())
	d.mu.Lock()
	if d.reads != reads+1 {
		t.Fatal("team refresh missed Agent page")
	}
	d.putErr = &heyaapi.Error{Status: 409}
	d.getErr = &heyaapi.Error{Status: 503}
	d.mu.Unlock()
	before := h.a.state.AgentsView().Page
	h.a.state.ChangeAgents(context.Background(), heyaapi.AgentsChange{Rev: before.Rev, Main: &before.Team.Main})
	view := h.a.state.AgentsView()
	if view.Conflict || view.Error == "" || view.Page != before {
		t.Fatal("failed refresh claimed success or changed page")
	}
}

func TestAgentsModelIncludesUnspecifiedEffort(t *testing.T) {
	var model heyaapi.AgentModel
	if err := json.Unmarshal([]byte(`{"id":"model","efforts":["low"],"allowDefaultEffort":true}`), &model); err != nil {
		t.Fatal(err)
	}
	got := agentModelPicks(heyaapi.AgentRow{ID: "tool"}, heyaapi.AgentAccount{ID: "sub"}, model)
	want := []heyaapi.AgentPick{{Agent: "tool", Account: "sub", Model: "model"}, {Agent: "tool", Account: "sub", Model: "model", Effort: "low"}}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("got %#v, want %#v", got, want)
	}
}

// Adding a backup does not offer a pick in use: of two accounts with the model
// at that tier, the free one is added (codex-sol 评审).
func TestAgentsBackupSkipsUsedAccount(t *testing.T) {
	api := agentsFixture()
	d := api.agentsData()
	d.mu.Lock()
	codex := &d.page.Agents[0]
	codex.Accounts = append(codex.Accounts, heyaapi.AgentAccount{ID: "sub2", Label: "第二账号", On: true, Cost: "subscription",
		Models: []heyaapi.AgentModel{{ID: "model", Label: "示例模型", On: true, Efforts: []string{"low", "high"}}}})
	d.mu.Unlock()
	h, tt := readyAgents(t, api)
	showAgentSegment(h.a, tt, agentSegDivision)
	openBackupMenu(h.a, tt, "change")
	pickSteps3(t, tt, "OpenAI", "示例工具 · 第二账号", "高")
	waitAgents(t, h)
	d.mu.Lock()
	defer d.mu.Unlock()
	if len(d.bodies) != 1 {
		t.Fatalf("该加上第二个账号：%v", d.bodies)
	}
	got := d.bodies[0].Lanes["change"].Backups
	if last := got[len(got)-1]; last.Account != "sub2" || last.Model != "model" || last.Effort != "high" {
		t.Fatal(got)
	}
}

// Claude API direct leads and chats; the three lanes do not offer it (the server refuses it there).
func TestAgentsLeadOnlyStaysOutOfLanes(t *testing.T) {
	page := heyaapi.AgentsPage{Agents: []heyaapi.AgentRow{
		{ID: "claude-code", Label: "Claude Code", On: true, Accounts: []heyaapi.AgentAccount{{ID: "sub", Label: "Sub", On: true, Models: []heyaapi.AgentModel{{ID: "claude-opus-5-5", Label: "Opus 5.5", On: true}}}}},
		{ID: "claude-api", Label: "Heya 直连", On: true, LeadOnly: true, Accounts: []heyaapi.AgentAccount{{ID: "direct", Label: "Direct", On: true, Models: []heyaapi.AgentModel{{ID: "claude-opus-5-5", Label: "Opus 5.5", On: true}}}}},
	}}
	accounts := func(lane string) []string {
		var out []string
		for _, choice := range (&App{}).agentPickChoices(page, lane, appstate.Snapshot{}) {
			out = append(out, choice.account)
		}
		return out
	}
	if got := accounts("main"); !reflect.DeepEqual(got, []string{"claude-code/sub", "claude-api/direct"}) {
		t.Fatalf("主聊天的候选: %v", got)
	}
	if got := accounts("change"); !reflect.DeepEqual(got, []string{"claude-code/sub"}) {
		t.Fatalf("派单线的候选: %v", got)
	}
}

// Before the seat status loads, a task's "hand to" list leaves out Claude API direct as it does Claude Code.
func TestDispatchSeatsLeaveOutNativeBeforeStatus(t *testing.T) {
	snap := appstate.Snapshot{Seats: []heyaapi.Seat{{Name: "direct", Adapter: "native-api"}, {Name: "cc", Adapter: "claude"}, {Name: "worker", Adapter: "aiw"}}}
	var names []string
	for _, seat := range dispatchSeats(snap) {
		names = append(names, seat.Name)
	}
	if !reflect.DeepEqual(names, []string{"worker"}) {
		t.Fatalf("派单候选: %v", names)
	}
}
