package main

import (
	"context"
	"github.com/egoist/mygo/ui"
	"os"
	"path/filepath"
	"testing"
	"time"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
)

func TestDivisionConnectKeyInPlace(t *testing.T) {
	api := agentsFixture()
	signedOut := false
	api.accounts().list.Local = []heyaapi.LocalCLI{{Kind: "claude", CLI: "Claude Code", Found: true, SignedIn: &signedOut}}
	api.providerAdd().afterAdd = func() {
		d := api.agentsData()
		d.mu.Lock()
		defer d.mu.Unlock()
		d.page.Agents = append(d.page.Agents, heyaapi.AgentRow{ID: "new-tool", Label: "New tool", On: true, Accounts: []heyaapi.AgentAccount{{ID: "new-account", Credential: "xai-claude", Label: "New account", Cost: "metered", On: true, Models: []heyaapi.AgentModel{{ID: "new-model", Label: "New model", On: true}}}}})
	}
	h, tt := readyAgents(t, api)
	h.a.state.RefreshProviders(context.Background())
	old := h.a.state.AgentsView().Page.Team.Main
	showAgentSegment(h.a, tt, agentSegDivision)
	mustClick(t, tt, "更换主 Agent首选")
	tt.Frame()
	mustLabel(t, tt, "已连好")
	saveConnectShot(t, tt, "division-picker")
	mustClick(t, tt, "＋ 没有订阅？填一个 API 密钥（按量付费）")
	waitFor(t, func() bool { tt.Frame(); return tt.HasText("xAI") })
	if h.a.aiManaging || !h.a.aiAdd.inline {
		t.Fatal("connection left division")
	}
	pickPreset(t, tt, "xAI")
	saveConnectShot(t, tt, "division-api-form")
	key := newKey(t)
	typeUnder(t, tt, "API 密钥", key)
	mustClick(t, tt, "试一下并添加")
	waitFor(t, func() bool {
		tt.Frame()
		return h.a.state.AgentsView().Page.Team.Main.Agent == "new-tool" && h.a.agentConnect == nil
	})
	page := h.a.state.AgentsView().Page
	if len(page.Team.MainBackups) != 1 || page.Team.MainBackups[0] != old {
		t.Fatalf("old primary not backup 1: %+v", page.Team.MainBackups)
	}
	noKeyAnywhere(t, tt, key)
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		if err := os.MkdirAll(dir, 0755); err != nil {
			t.Fatal(err)
		}
		saveShot(t, tt, filepath.Join(dir, "division-connected.png"))
	}
}

func TestDivisionConnectBackClearsSecret(t *testing.T) {
	h, tt := readyAgents(t, agentsFixture())
	h.a.state.RefreshProviders(context.Background())
	showAgentSegment(h.a, tt, agentSegDivision)
	mustClick(t, tt, "更换主 Agent首选")
	tt.Frame()
	mustClick(t, tt, "＋ 没有订阅？填一个 API 密钥（按量付费）")
	tt.Frame()
	cloudShot(t, tt, "division-connect-back")
	h.a.aiAdd.key = newKey(t)
	mustClick(t, tt, "← 回到列表")
	tt.Frame()
	if h.a.aiAdd.key != "" || h.a.agentConnect != nil {
		t.Fatal("back retained connection/secret")
	}
	mustLabel(t, tt, "已连好")
	mustClick(t, tt, "＋ 没有订阅？填一个 API 密钥（按量付费）")
	tt.Frame()
	h.a.aiAdd.key = newKey(t)
	mustClick(t, tt, "关闭")
	tt.Frame()
	if h.a.aiAdd.key != "" || h.a.agentConnect != nil {
		t.Fatal("close retained connection/secret")
	}
}

func saveConnectShot(t *testing.T, tt *ui.Tester, name string) {
	t.Helper()
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		if err := os.MkdirAll(dir, 0755); err != nil {
			t.Fatal(err)
		}
		saveShot(t, tt, filepath.Join(dir, name+".png"))
	}
}

func TestDivisionConnectionIgnoresUnrelatedCredential(t *testing.T) {
	h, tt := readyAgents(t, agentsFixture())
	showAgentSegment(h.a, tt, agentSegDivision)
	h.a.agentConnect = &agentConnectFlow{key: "primary:main", stage: "select", names: []string{"another-credential"}, deadline: h.a.now().Add(time.Minute)}
	*h.a.agentMenu("primary:main") = true
	tt.Frame()
	if h.a.agentConnect == nil || h.a.agentConnect.stage != "select" {
		t.Fatal("selected an unrelated credential")
	}
	mustLabel(t, tt, "已添加账号，但还没有能干这活的 Agent。可回到列表重选。")
}

func TestDivisionAPIAccountSurvivesLocalSignOut(t *testing.T) {
	api := agentsFixture()
	page := api.agentsData().page
	signedOut := false
	page.Agents[0].SignedIn = &signedOut
	page.Agents[0].Accounts[0].Cost = "metered"
	page.Agents[0].Accounts[0].APIHost = "https://example.com"
	choices := (&App{}).agentPickChoices(page, "main", appstate.Snapshot{})
	for _, choice := range choices {
		if choice.account == "codex/sub" && choice.model == "model" && !choice.off {
			return
		}
	}
	t.Fatal("local sign-out hid the independent API account")
}
