package main

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"heya/apps/desktop/internal/pages/usage"
	"strings"
	"testing"

	"heya/apps/desktop/internal/heyaapi"
)

func TestDivisionFirstChoiceAndReminderPersists(t *testing.T) {
	api := agentsFixture()
	d := api.agentsData()
	connected := d.page
	sources := api.teamData().ais.Sources
	api.teamData().ais.Sources = nil
	api.accounts().list.Accounts = nil
	d.page.Agents, d.page.Team.Main = nil, heyaapi.AgentPick{}
	h, tt := readyAgents(t, api)
	showAgentSegment(h.a, tt, agentSegDivision)
	mustLabel(t, tt, "先给主 Agent 选一个")
	mustLabel(t, tt, "选主 Agent")
	if hasLabel(tt, "更换改东西首选") {
		t.Fatal("other roles are selectable before main")
	}
	saveConnectShot(t, tt, "division-empty")
	d.mu.Lock()
	d.page = connected
	d.mu.Unlock()
	api.teamData().ais.Sources = sources
	h.a.state.RefreshTeam(context.Background())
	h.a.state.RefreshAgents(context.Background())
	tt.Frame()
	mustLabel(t, tt, "做完把关最好换一家")
	saveConnectShot(t, tt, "division-reminder")
	requireSameButtonHeight(t, tt, "以后再说", "给做完把关选一个")
	cloudShot(t, tt, "division-reminder")
	mustClick(t, tt, "以后再说")
	tt.Frame()
	data, err := os.ReadFile(h.a.divisionPreferencePath())
	if err != nil || !strings.Contains(string(data), `"reviewNudgeDismissed":true`) {
		t.Fatalf("reminder not persisted: %s %v", data, err)
	}
	h.a.divisionPrefs = divisionPreferences{}
	d.mu.Lock()
	d.page.Team.Main = heyaapi.AgentPick{}
	d.mu.Unlock()
	h.a.state.RefreshAgents(context.Background())
	tt.Frame()
	d.mu.Lock()
	d.page = connected
	d.mu.Unlock()
	h.a.state.RefreshAgents(context.Background())
	tt.Frame()
	if hasLabel(tt, "做完把关最好换一家") {
		t.Fatal("dismissed reminder appeared again")
	}
}

func TestDivisionMakerWarningAndUsageIdentity(t *testing.T) {
	api := agentsFixture()
	d := api.agentsData()
	d.page.Agents[0].Accounts[0].Models[0].Maker = "first"
	d.page.Agents[1].Accounts[0].Models[0].Maker = "second"
	// Review is the change tool's maker, different from main's maker.
	other := *d.page.Team.Hand["check"].Primary.Pick
	change := d.page.Team.Hand["change"]
	change.Primary.Pick = &other
	d.page.Team.Hand["change"] = change
	h, tt := readyAgents(t, api)
	showAgentSegment(h.a, tt, agentSegDivision)
	host := &divisionUsageHost{usageHost: usageHost{h.a}, value: heyaapi.AppUsage{Accounts: []heyaapi.UsageAccount{
		{Account: "wrong", Kind: "chatgpt", Label: "示例账号", Windows: []heyaapi.UsageWindow{{Window: "week", Used: 99}}},
		{Account: "sub", Kind: "chatgpt", Windows: []heyaapi.UsageWindow{{Window: "week", Used: 23}}},
	}}}
	h.a.aiUsage = usage.New(host)
	h.a.aiUsage.Wanted(true)
	tt.Frame()
	mustLabel(t, tt, "换一家")
	mustLabel(t, tt, checkSameMakerNote(*h.a.state.AgentsView().Page))
	mustLabel(t, tt, "本周已用 23%")
	if hasLabel(tt, "本周已用 99%") {
		t.Fatal("quota matched account label")
	}
	saveConnectShot(t, tt, "division-same-maker")
	page := h.a.state.AgentsView().Page
	// Sharing only main's maker must not warn when another company writes.
	page.Agents[1].Accounts[0].Models[0].Maker = "second"
	if divisionSameMaker(*page, h.a.state.Snapshot(), page.Team.Main) {
		t.Fatal("review compared with main instead of the change first choice")
	}
	page.Team.Hand["change"] = heyaapi.AgentLane{Primary: heyaapi.AgentAssignment{Kind: "self"}}
	if !divisionSameMaker(*page, h.a.state.Snapshot(), page.Team.Main) {
		t.Fatal("main writing itself must be the comparison target")
	}
	page.Agents[1].Accounts[0].Models[0].Maker = ""
	if divisionSameMaker(*page, h.a.state.Snapshot(), other) {
		t.Fatal("unknown maker guessed from model name")
	}
	host.err = errors.New("offline")
	h.a.aiUsage.Wanted(true)
	if got := h.a.divisionUsage(*page, page.Team.Main); got != "" {
		t.Fatalf("failed usage shown: %s", got)
	}
}

type divisionUsageHost struct {
	usageHost
	value heyaapi.AppUsage
	err   error
}

func (h *divisionUsageHost) Read(done func(heyaapi.AppUsage, error)) { done(h.value, h.err) }

func TestDivisionShowsCheckSuggestion(t *testing.T) {
	api := agentsFixture()
	page := &api.agentsData().page
	pick := *page.Team.Hand["check"].Primary.Pick
	page.Team.Hand["check"] = heyaapi.AgentLane{Primary: heyaapi.AgentAssignment{Kind: "self"}}
	page.CheckSuggestion = &heyaapi.CheckSuggestion{Pick: pick, Label: "Kimi", Reason: "写的代码会请另一家检查"}
	h, tt := readyAgents(t, api)
	showAgentSegment(h.a, tt, agentSegDivision)
	for _, text := range []string{"让 Kimi 做完把关？", "写的代码会请另一家检查", "好", "不用"} {
		mustLabel(t, tt, text)
	}
	if dir := os.Getenv("HEYA_SHOT"); dir != "" { // #1391 证据页的截图
		saveShot(t, tt, filepath.Join(dir, "mac-check-suggestion.png"))
	}
}
