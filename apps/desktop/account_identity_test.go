package main

import (
	"github.com/egoist/mygo/ui"
	"os"
	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"testing"
)

func identityPickRow() pickModelRow {
	return pickModelRow{key: "opus", name: "Opus 5.5", choices: []pickChoice{
		{account: "sub", identity: "subscription", accountLabel: "Claude 订阅", model: "claude-opus-5-5", name: "Opus 5.5", maker: "anthropic", makerLabel: "Anthropic", tiers: []string{"medium"}},
		{account: "direct", identity: "api", native: true, accountLabel: "Claude 官方 API", model: "claude-opus-5-5", name: "Opus 5.5", maker: "anthropic", makerLabel: "Anthropic", tiers: []string{"medium"}},
		{account: "cli", identity: "api", accountLabel: "Claude 官方 API", model: "claude-opus-5-5", name: "Opus 5.5", maker: "anthropic", makerLabel: "Anthropic", tiers: []string{"medium"}},
	}}
}
func TestPickStepsAccountIdentity(t *testing.T) {
	row := identityPickRow()
	choices := row.accountChoices("")
	if len(choices) != 2 || choices[1].account != "cli" {
		t.Fatalf("want two credentials with CLI default: %+v", choices)
	}
	if choices := row.accountChoices("direct"); len(choices) != 2 || choices[1].account != "direct" {
		t.Fatalf("direct session must stay direct: %+v", choices)
	}
	row.choices = row.choices[1:]
	if len(row.accountChoices("")) != 1 {
		t.Fatal("same credential must not show account section")
	}
}
func TestPickStepsAccountIdentityShot(t *testing.T) {
	out := os.Getenv("SHOT")
	if out == "" {
		t.Skip("SHOT not set")
	}
	row := identityPickRow()
	browse := pickerBrowse{open: true, maker: "anthropic", model: "anthropic/opus 5.5"}
	tt := ui.NewTester(func(c *ui.Context) {
		pickSteps(c, &browse, pickMenu{choices: row.choices, at: pickAt{"sub", "claude-opus-5-5", "medium"}, pick: func(pickAt, bool) {}})
	}, 680, 420)
	tt.Frame()
	mustLabel(t, tt, "Claude 订阅")
	mustLabel(t, tt, "Claude 官方 API")
	if n := countLabel(tt, "Claude 官方 API"); n != 1 {
		t.Fatalf("API row count: %d", n)
	}
	saveShot(t, tt, out)
}

func TestAccountIdentityMainSettingsKeepsBothTools(t *testing.T) {
	a := &App{}
	page := heyaapi.AgentsPage{Agents: []heyaapi.AgentRow{
		{ID: "claude-code", On: true, Accounts: []heyaapi.AgentAccount{{ID: "key", Identity: "api", On: true, Models: []heyaapi.AgentModel{{ID: "opus", Label: "Opus", On: true}}}}},
		{ID: "claude-api", On: true, LeadOnly: true, Accounts: []heyaapi.AgentAccount{{ID: "direct", Identity: "api", On: true, Models: []heyaapi.AgentModel{{ID: "opus", Label: "Opus", On: true}}}}},
	}}
	choices := a.agentPickChoices(page, "main", appstate.Snapshot{})
	if len(choices) != 2 || choices[0].identity != "" || choices[1].identity != "" {
		t.Fatalf("main must offer both tools: %+v", choices)
	}
}

func TestAccountIdentityTierKeepsCurrentDirectRow(t *testing.T) {
	row := identityPickRow()
	for i := range row.choices {
		if row.choices[i].account == "direct" {
			row.choices[i].tiers = []string{""}
		}
	}
	choice := row.choice("medium", true, []string{"direct"})
	if choice.account != "direct" || choice.tierFor("medium") != "" {
		t.Fatalf("direct session moved to CLI: %+v", choice)
	}
}

func TestAccountIdentityDirectMenuDoesNotOfferCLITiers(t *testing.T) {
	row := identityPickRow()
	row.choices[1].tiers = nil
	tt := ui.NewTester(func(c *ui.Context) {
		browse := pickerBrowse{open: true, maker: "anthropic", model: "anthropic/opus 5.5"}
		pickSteps(c, &browse, pickMenu{choices: row.choices, at: pickAt{"direct", "claude-opus-5-5", ""}, pick: func(pickAt, bool) {}})
	}, 680, 420)
	tt.Frame()
	if hasText(tt, "medium") {
		t.Fatal("direct connection must not offer an ineffective CLI tier")
	}
	mustLabel(t, tt, "Claude 订阅")
}
