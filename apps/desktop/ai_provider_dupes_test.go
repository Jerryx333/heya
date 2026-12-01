package main

import (
	"os"
	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"path/filepath"
	"strings"
	"testing"
)

func TestAIProvidersGroupedLegacy(t *testing.T) {
	api := emptyProvidersFixture()
	api.accounts().list.Accounts = []heyaapi.Account{{Name: "anthropic-api"}, {Name: "claude-direct", Disabled: true}}
	api.providersData().list.Legacy = []heyaapi.AILegacyProvider{{Account: "anthropic-api", Label: "Anthropic", Agent: "claude", Kind: "api", Legacy: true, Accounts: []heyaapi.AILegacyProvider{{Account: "anthropic-api", Agent: "claude", Kind: "api"}, {Account: "claude-direct", Agent: "native-api", Kind: "native-api"}}}}
	h, tt := readyProviders(t, api)
	rows := h.a.aiProviderRows(h.a.state.Snapshot(), h.a.state.AgentsView(), h.a.state.AccountsView(), h.a.state.ProvidersView())
	if len(rows) != 1 || rows[0].off || !strings.Contains(rows[0].status, "部分停用") || !strings.Contains(rows[0].status, "Claude Code、Heya 直连") {
		t.Fatalf("rows: %+v", rows)
	}
	tt.Frame()
	if dir := os.Getenv("HEYA_SHOT"); dir != "" {
		if err := os.MkdirAll(dir, 0755); err != nil {
			t.Fatal(err)
		}
		saveShot(t, tt, filepath.Join(dir, "ai-providers-real-dupes-after.png"))
	}
	for _, on := range []bool{false, true} {
		rows[0].toggle(on)
		waitFor(t, func() bool { return len(api.accounts().asked()) == map[bool]int{false: 2, true: 4}[on] })
	}
	got := strings.Join(api.accounts().asked(), ",")
	if got != "disable:anthropic-api,disable:claude-direct,enable:anthropic-api,enable:claude-direct" {
		t.Fatal(got)
	}
}

func TestAIProvidersGroupedAgentPausesAndFailure(t *testing.T) {
	api := agentsFixture()
	d := api.agentsData()
	d.page.Agents[0].Accounts = []heyaapi.AgentAccount{{ID: "a", Credential: "anthropic-api", On: true}, {ID: "b", Credential: "claude-direct", On: false}}
	api.providersData().list.Legacy = []heyaapi.AILegacyProvider{{Account: "anthropic-api", Label: "Anthropic", Accounts: []heyaapi.AILegacyProvider{{Account: "anthropic-api", Agent: "claude"}, {Account: "claude-direct", Agent: "native-api"}}}}
	h, _ := readyProviders(t, api)
	var row aiProviderRow
	// Find the legacy row independently of how many subscription rows the fixture has.
	for _, r := range h.a.aiProviderRows(h.a.state.Snapshot(), h.a.state.AgentsView(), h.a.state.AccountsView(), h.a.state.ProvidersView()) {
		if r.kind == providerLegacy {
			row = r
		}
	}
	row.toggle(false)
	waitFor(t, func() bool { d.mu.Lock(); defer d.mu.Unlock(); return len(d.bodies) == 1 })
	d.mu.Lock()
	if len(d.bodies[0].Pauses) != 2 || !d.bodies[0].Pauses[0].Paused || !d.bodies[0].Pauses[1].Paused {
		t.Fatal(d.bodies)
	}
	d.mu.Unlock()
	waitFor(t, func() bool { return h.a.state.ProvidersView().Working == "" })
	d.mu.Lock()
	d.putErr = &heyaapi.Error{Status: 422, Code: "cannot-change-both"}
	d.mu.Unlock()
	row.toggle(true)
	waitFor(t, func() bool { return h.a.state.ProvidersView().FailedID == "anthropic-api" })
	rows := h.a.aiProviderRows(h.a.state.Snapshot(), h.a.state.AgentsView(), h.a.state.AccountsView(), h.a.state.ProvidersView())
	for _, r := range rows {
		if r.kind == providerLegacy && r.problem != "cannot-change-both" {
			t.Fatal(r.problem)
		}
	}
}

func TestAIProvidersGroupedOldAccountsFailure(t *testing.T) {
	api := emptyProvidersFixture()
	api.accounts().list.Accounts = []heyaapi.Account{{Name: "a"}, {Name: "b"}}
	api.accounts().err = &heyaapi.AccountError{Code: "other", Message: "failed-member"}
	api.providersData().list.Legacy = []heyaapi.AILegacyProvider{{Account: "a", Label: "Anthropic", Accounts: []heyaapi.AILegacyProvider{{Account: "a", Agent: "claude"}, {Account: "b", Agent: "native-api"}}}}
	h, _ := readyProviders(t, api)
	row := h.a.aiProviderRows(h.a.state.Snapshot(), h.a.state.AgentsView(), h.a.state.AccountsView(), h.a.state.ProvidersView())[0]
	row.toggle(false)
	waitFor(t, func() bool { return h.a.state.ProvidersView().FailedID == "a" })
	rows := h.a.aiProviderRows(h.a.state.Snapshot(), h.a.state.AgentsView(), h.a.state.AccountsView(), h.a.state.ProvidersView())
	if len(api.accounts().asked()) != 2 || !strings.Contains(rows[0].problem, "a: failed-member") || !strings.Contains(rows[0].problem, "b: failed-member") {
		t.Fatalf("%+v, %v", rows, api.accounts().asked())
	}
}

func TestAIProvidersLegacyWaitsForBothSources(t *testing.T) {
	api := emptyProvidersFixture()
	h, _ := readyProviders(t, api)
	for _, loaded := range []string{"neither", "agents", "accounts"} {
		agents, accounts := h.a.state.AgentsView(), h.a.state.AccountsView()
		if loaded == "agents" {
			agents.Page = &heyaapi.AgentsPage{}
		} else {
			agents.Page = nil
		}
		if loaded != "accounts" {
			accounts.List = nil
		}
		row := h.a.aiLegacyProviderRow(h.a.state.Snapshot(), agents, accounts, appstate.ProvidersView{}, heyaapi.AILegacyProvider{Account: "missing"})
		if row.busy || row.locked != "" || row.problem != "" {
			t.Fatalf("%s: %+v", loaded, row)
		}
	}
}

func TestAIProvidersGroupedMissingMemberStillToggles(t *testing.T) {
	api := emptyProvidersFixture()
	api.accounts().list.Accounts = []heyaapi.Account{{Name: "found"}}
	legacy := heyaapi.AILegacyProvider{Account: "found", Accounts: []heyaapi.AILegacyProvider{{Account: "found", Agent: "claude"}, {Account: "missing", Agent: "native-api"}}}
	h, _ := readyProviders(t, api)
	agents := h.a.state.AgentsView()
	agents.Page = &heyaapi.AgentsPage{}
	row := h.a.aiLegacyProviderRow(h.a.state.Snapshot(), agents, h.a.state.AccountsView(), appstate.ProvidersView{}, legacy)
	if row.busy || row.locked != "" || !strings.Contains(row.problem, "missing") || row.toggle == nil {
		t.Fatalf("%+v", row)
	}
	for i, on := range []bool{false, true} {
		row.toggle(on)
		waitFor(t, func() bool { return len(api.accounts().asked()) == i+1 && h.a.state.ProvidersView().Working == "" })
	}
	if got := strings.Join(api.accounts().asked(), ","); got != "disable:found,enable:found" {
		t.Fatal(got)
	}
}
