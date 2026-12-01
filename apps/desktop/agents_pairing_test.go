package main

import (
	"context"
	"testing"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
)

//  review: the page pairs an Agent account with the old answers only on
// the one definite link both carry, the account's credential name. These
// fixtures are written the way the backend answers (src/agents/roster.ts and
// src/setup/account.ts users) rather than derived by fillAgentsFromLegacy.

func textPtr(text string) *string { return &text }

func pairAgent(id string, accounts ...heyaapi.AgentAccount) heyaapi.AgentRow {
	return heyaapi.AgentRow{ID: id, Label: id, On: true, Accounts: accounts}
}

func pairAccount(id string, models ...heyaapi.AgentModel) heyaapi.AgentAccount {
	return heyaapi.AgentAccount{ID: id, Label: id, On: true, Models: models}
}

func TestOldAccountForUsesTheCredentialNameOnly(t *testing.T) {
	// Two tools list the same account id 「default」; only the credential tells
	// whose account row is whose. An account id that looks like a credential
	// name is not a link.
	list := &heyaapi.AccountsResponse{Accounts: []heyaapi.Account{
		{Name: "claude-main", Label: "Claude"},
		{Name: "codex-work", Label: "Codex"},
		{Name: "default", Label: "同名账号"},
	}}
	for _, credential := range []string{"claude-main", "codex-work", "default"} {
		got := oldAccountFor(list, credential)
		if got == nil || got.Name != credential {
			t.Fatalf("%s -> %v, want %s", credential, got, credential)
		}
	}
	// An account without a credential has no row to act on: no name guessing.
	for _, credential := range []string{"", "claude-code", "codex", "Default"} {
		if got := oldAccountFor(list, credential); got != nil {
			t.Fatalf("%q took %q by name", credential, got.Name)
		}
	}
	if got := oldAccountFor(nil, "claude-main"); got != nil {
		t.Fatal("no account list matched something")
	}
}

// A free tool or a local sign-in has no credential. Its account id may equal
// an account name in /api/accounts, but that is not a link: the row gets no
// rename, sign-in or delete.
func TestAgentAccountWithoutCredentialHasNoAccountActions(t *testing.T) {
	yes := true
	api := &testAPI{}
	api.accounts().list = heyaapi.AccountsResponse{Accounts: []heyaapi.Account{
		{Name: "work", Kind: "chatgpt", Label: "工作", SignedIn: &yes},
		{Name: "default", Kind: "chatgpt", Label: "同名账号", SignedIn: &yes},
	}}
	d := api.agentsData()
	d.getErr = nil
	d.page = heyaapi.AgentsPage{Rev: "rev", Team: heyaapi.AgentTeam{Rev: "rev", Hand: map[string]heyaapi.AgentLane{}}, Agents: []heyaapi.AgentRow{
		{ID: "claude-code", Label: "Claude Code", On: true, Accounts: []heyaapi.AgentAccount{
			{ID: "default", Credential: "work", Label: "工作", On: true, Models: []heyaapi.AgentModel{{ID: "opus", Label: "Opus", On: true}}},
		}},
		{ID: "qwen-code", Label: "Qwen Code", On: true, Accounts: []heyaapi.AgentAccount{
			{ID: "default", Label: "本机登录", On: true, Models: []heyaapi.AgentModel{{ID: "qwen", Label: "Qwen", On: true}}},
		}},
	}}
	h := newTestApp(t, api, true)
	h.waitReady(t)
	h.a.state.RefreshAgents(context.Background())
	h.a.state.RefreshAccounts(context.Background())
	tt := ui.NewTester(func(c *ui.Context) {
		ui.Column(c).Fill().Gap(16).Children(func() { h.a.agentsTab(c, h.a.state.Snapshot()) })
	}, 900, 1400)
	tt.Frame()
	tt.Frame()
	openAgentTool(t, h.a, tt, "Claude Code")
	mustClick(t, tt, "工作 的操作")
	tt.Frame()
	mustLabel(t, tt, "改名 工作")
	*h.a.agentMenu("card:account:work") = false
	openAgentTool(t, h.a, tt, "Qwen Code")
	for _, label := range []string{"本机登录 的操作", "改名 本机登录", "重新登录 本机登录", "删除 本机登录", "改名 同名账号", "重新登录 同名账号", "删除 同名账号"} {
		if hasLabel(tt, label) {
			t.Fatalf("credentialless account got %q: %v", label, tt.Texts())
		}
	}
}

func TestAgentSourceForUsesTheAccountsOwnSource(t *testing.T) {
	// Two tools with an account of the same name, and two sources with the
	// same label: neither may decide the pairing.
	ais := &heyaapi.AIs{Sources: []heyaapi.AISource{
		{ID: "claude-code/default", Label: "Codex", Kind: "account"},
		{ID: "codex/default", Label: "Codex", Kind: "account"},
		{ID: "qwen-code/work", Label: "Qwen", Kind: "account"},
		{ID: "qwen-code/home", Label: "Qwen", Kind: "account"},
	}}
	for _, tc := range []struct{ agent, account, want string }{
		{"claude-code", "default", "claude-code/default"},
		{"codex", "default", "codex/default"},
		{"qwen-code", "work", "qwen-code/work"},
		{"qwen-code", "home", "qwen-code/home"},
	} {
		got := agentSourceFor(ais, pairAgent(tc.agent, pairAccount(tc.account)), pairAccount(tc.account))
		if got == nil || got.ID != tc.want {
			t.Fatalf("%s/%s -> %v, want %s", tc.agent, tc.account, got, tc.want)
		}
	}
}

func TestAgentSourceForLeavesUnpairedAccountAlone(t *testing.T) {
	// This source runs the account's model, and shares its label, but it is not
	// the account's source: taking it would put its quota and credits here.
	ais := &heyaapi.AIs{Sources: []heyaapi.AISource{
		{ID: "other/default", Label: "Codex", Kind: "account", Models: []heyaapi.AIModel{{Seat: "codex/default:gpt-main"}}},
	}}
	account := pairAccount("default", heyaapi.AgentModel{ID: "gpt-main", Label: "GPT"})
	if got := agentSourceFor(ais, pairAgent("codex", account), account); got != nil {
		t.Fatalf("unpaired account took %q by model/label", got.ID)
	}
}

func TestAgentSeatForTakesOnlyThePairsOwnSeat(t *testing.T) {
	model := heyaapi.AgentModel{ID: "gpt-main", Label: "Same label"}
	snapshot := appstate.Snapshot{Seats: []heyaapi.Seat{
		{Name: "codex/a:gpt-main", Model: textPtr("gpt-main")},
		{Name: "codex/a:gpt-other", Model: textPtr("gpt-other")},
		{Name: "codex/b:gpt-main", Model: textPtr("gpt-main")},
	}}
	a := &heyaapi.AISource{ID: "codex/a", Models: []heyaapi.AIModel{{Seat: "codex/a:gpt-main", Label: "Same label"}}}
	b := &heyaapi.AISource{ID: "codex/b", Models: []heyaapi.AIModel{{Seat: "codex/b:gpt-main", Label: "Same label"}}}
	if got := agentSeatFor(snapshot, a, model); got == nil || got.Name != "codex/a:gpt-main" {
		t.Fatalf("a -> %v", got)
	}
	if got := agentSeatFor(snapshot, b, model); got == nil || got.Name != "codex/b:gpt-main" {
		t.Fatalf("b -> %v", got)
	}
	// A matching label with no seat of its own is not a link.
	labelled := &heyaapi.AISource{ID: "codex/a", Models: []heyaapi.AIModel{{Seat: "codex/a:gpt-other", Label: "Same label"}}}
	if got := agentSeatFor(snapshot, labelled, model); got != nil {
		t.Fatalf("label alone paired %q", got.Name)
	}
	if got := agentSeatFor(snapshot, nil, model); got != nil {
		t.Fatal("no source paired a seat")
	}
}

// The server accepts any catalog model for 改东西 (validPick has no read-only
// check for change), so the menu must leave the read-only ones out (
// review). A source that cannot be paired leaves the model in.
func TestAgentPickChoicesLeavesOutReadOnlyForChange(t *testing.T) {
	page := heyaapi.AgentsPage{Agents: []heyaapi.AgentRow{pairAgent("codex", pairAccount("sub",
		heyaapi.AgentModel{ID: "gpt-main", Label: "Main", On: true},
		heyaapi.AgentModel{ID: "gpt-read", Label: "Read", On: true}))}}
	snapshot := appstate.Snapshot{
		Seats: []heyaapi.Seat{
			{Name: "codex/sub:gpt-main", Model: textPtr("gpt-main")},
			{Name: "codex/sub:gpt-read", Model: textPtr("gpt-read")},
		},
		Team: appstate.TeamView{AIs: &heyaapi.AIs{Sources: []heyaapi.AISource{
			{ID: "codex/sub", Label: "Codex", Kind: "account", Models: []heyaapi.AIModel{
				{Seat: "codex/sub:gpt-main", CanWrite: true, Dispatchable: true},
				{Seat: "codex/sub:gpt-read", ReadOnly: true, Dispatchable: true},
			}},
		}}},
	}
	models := func(lane string) []string {
		var out []string
		for _, choice := range (&App{}).agentPickChoices(page, lane, snapshot) {
			out = append(out, choice.model)
		}
		return out
	}
	if got := models("change"); len(got) != 1 || got[0] != "gpt-main" {
		t.Fatalf("改东西 offered %v", got)
	}
	if got := models("main"); len(got) != 2 {
		t.Fatalf("主聊天 offered %v", got)
	}
}
