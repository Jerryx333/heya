package main

// Regression coverage for division connection and preference edge cases.

import (
	"context"
	"os"
	"path/filepath"
	"testing"

	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/locales"
)

// R1: connecting from the 「添加备用」 picker should add a backup, not replace the lane's primary.
func TestDivisionBackupConnectKeepsPrimary(t *testing.T) {
	api := agentsFixture()
	api.providerAdd().afterAdd = func() {
		d := api.agentsData()
		d.mu.Lock()
		defer d.mu.Unlock()
		d.page.Agents = append(d.page.Agents, heyaapi.AgentRow{ID: "new-tool", Label: "New tool", On: true, Accounts: []heyaapi.AgentAccount{{ID: "new-account", Credential: "xai-claude", Label: "New account", Cost: "metered", On: true, Models: []heyaapi.AgentModel{{ID: "new-model", Label: "New model", On: true}}}}})
	}
	h, tt := readyAgents(t, api)
	h.a.state.RefreshProviders(context.Background())
	old := h.a.state.AgentsView().Page.Team.Main
	oldBackups := h.a.state.AgentsView().Page.Team.MainBackups
	showAgentSegment(h.a, tt, agentSegDivision)
	openBackupMenu(h.a, tt, "main")
	mustClick(t, tt, "＋ 没有订阅？填一个 API 密钥（按量付费）")
	waitFor(t, func() bool { tt.Frame(); return tt.HasText("xAI") })
	pickPreset(t, tt, "xAI")
	typeUnder(t, tt, "API 密钥", newKey(t))
	mustClick(t, tt, "试一下并添加")
	waitFor(t, func() bool {
		tt.Frame()
		p := h.a.state.AgentsView().Page
		return p.Team.Main.Agent == "new-tool" || len(p.Team.MainBackups) > len(oldBackups) && h.a.agentConnect == nil
	})
	p := h.a.state.AgentsView().Page
	t.Logf("before: main=%v backups=%v", old, oldBackups)
	t.Logf("after : main=%v backups=%v", p.Team.Main, p.Team.MainBackups)
	if p.Team.Main != old {
		t.Fatalf("BUG: connect started from 添加备用 replaced main's primary")
	}
}

// R3: a corrupt division.json.
func TestDivisionCorruptPreferences(t *testing.T) {
	api := agentsFixture()
	d := api.agentsData()
	connected := d.page
	d.page.Team.Main = heyaapi.AgentPick{}
	h, tt := readyAgents(t, api)
	if err := os.MkdirAll(filepath.Dir(h.a.divisionPreferencePath()), 0700); err != nil {
		t.Fatal(err)
	}
	os.WriteFile(h.a.divisionPreferencePath(), []byte("{not json"), 0600)
	showAgentSegment(h.a, tt, agentSegDivision)
	d.mu.Lock()
	d.page = connected
	d.mu.Unlock()
	h.a.state.RefreshAgents(context.Background())
	tt.Frame()
	if hasLabel(tt, locales.AiReviewSaveFailed()) || !hasLabel(tt, locales.AiReviewReminder()) {
		t.Fatal("corrupt preferences must behave as not dismissed")
	}
}

// R4: no themeFile (path ""): 以后再说 / 给做完把关选一个 do nothing but show the error.
func TestDivisionNoPreferencePath(t *testing.T) {
	api := agentsFixture()
	d := api.agentsData()
	connected := d.page
	d.page.Team.Main = heyaapi.AgentPick{}
	h, tt := readyAgents(t, api)
	h.a.themeFile = ""
	showAgentSegment(h.a, tt, agentSegDivision)
	d.mu.Lock()
	d.page = connected
	d.mu.Unlock()
	h.a.state.RefreshAgents(context.Background())
	tt.Frame()
	mustClick(t, tt, locales.AiReviewChoose())
	tt.Frame()
	if !*h.a.agentMenu("primary:check") || !h.a.divisionPrefs.Dismissed || hasLabel(tt, locales.AiReviewSaveFailed()) {
		t.Fatal("no settings path must still dismiss for this run and open picker")
	}
}

// R5: English summary with one account / one agent.
func TestDivisionSummaryPluralEnglish(t *testing.T) {
	h, tt := readyAgents(t, agentsFixture())
	showLanguage(t, tt, "en")
	showAgentSegment(h.a, tt, agentSegDivision)
	if got := locales.AiConnectedSummary(1, 1); got != "Connected accounts and Agents · 1 account · 1 Agent ›" {
		t.Fatalf("singular: %s", got)
	}
	if got := locales.AiConnectedSummary(2, 2); got != "Connected accounts and Agents · 2 accounts · 2 Agents ›" {
		t.Fatalf("plural: %s", got)
	}
}

func TestDivisionInheritedReviewSameMaker(t *testing.T) {
	api := agentsFixture()
	api.agentsData().page.Team.Hand["check"] = heyaapi.AgentLane{Primary: heyaapi.AgentAssignment{Kind: "self"}}
	h, tt := readyAgents(t, api)
	showAgentSegment(h.a, tt, agentSegDivision)
	mustLabel(t, tt, locales.AiReviewSelfSameMaker())
	saveConnectShot(t, tt, "division-self-review")
	policy := h.a.state.Snapshot().Team.Policy
	policy.Guards["cross-vendor-review"] = false
	tt.Frame()
	if hasLabel(tt, locales.AiReviewSelfSameMaker()) {
		t.Fatal("guard off must hide warning")
	}
}

func TestDivisionReminderLaterWithoutPreferencePath(t *testing.T) {
	api := agentsFixture()
	h, tt := readyAgents(t, api)
	h.a.themeFile = ""
	h.a.divisionPrefs = divisionPreferences{loaded: true, show: true}
	showAgentSegment(h.a, tt, agentSegDivision)
	mustClick(t, tt, locales.AiReviewLater())
	tt.Frame()
	if !h.a.divisionPrefs.Dismissed || hasLabel(tt, locales.AiReviewReminder()) || hasLabel(tt, locales.AiReviewSaveFailed()) {
		t.Fatal("later must dismiss only for this run")
	}
	h.a.divisionPrefs = divisionPreferences{loaded: true, show: true}
	tt.Frame()
	mustLabel(t, tt, locales.AiReviewReminder())
}

func TestDivisionReminderChooseDespiteWriteFailure(t *testing.T) {
	h, tt := readyAgents(t, agentsFixture())
	blocked := filepath.Join(t.TempDir(), "blocked")
	if err := os.WriteFile(blocked, []byte("file"), 0600); err != nil {
		t.Fatal(err)
	}
	h.a.themeFile = filepath.Join(blocked, "theme.json")
	h.a.divisionPrefs = divisionPreferences{loaded: true, show: true}
	showAgentSegment(h.a, tt, agentSegDivision)
	mustClick(t, tt, locales.AiReviewChoose())
	tt.Frame()
	if !*h.a.agentMenu("primary:check") {
		t.Fatal("write failure blocked choosing reviewer")
	}
	if h.a.divisionPrefs.failure == "" {
		t.Fatal("actual write failure must remain visible")
	}
}
