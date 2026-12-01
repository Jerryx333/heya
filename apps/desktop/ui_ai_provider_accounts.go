package main

import (
	"strings"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/locales"
)

// Settings → AI → 供应商: one row a 号 as heya counts them (/app/ais accounts,
//,), not one an Agent page entry: its name, models, how it is
// paid, sign-in and quota are heya's. The switch pauses all its entries; its
// details are its first entry's.

// aiSubscriptionRows are the subscription rows: heya's 号s billed by
// subscription; from an older heya without them, its subscription sources by
// their names alone.
func (a *App) aiSubscriptionRows(snapshot appstate.Snapshot, agents appstate.AgentsView, accounts appstate.AccountsView, now int64) []aiProviderRow {
	ais := snapshot.Team.AIs
	var rows []aiProviderRow
	if ais.Accounts == nil {
		for _, source := range ais.Sources {
			if aiSubscriptionSource(source) {
				account := heyaapi.AIAccount{ID: source.ID, Label: source.Label, Billing: source.Billing, Entries: []string{source.ID}, Paused: source.Paused, Quota: source.Quota}
				// Signed in as the Agent page and the account list say.
				if agent, entry := aiAgentAccount(agents.Page, source.ID); entry != nil {
					account.SignedIn, account.Credential = agent.SignedIn, entry.Credential
					if old := oldAccountFor(accounts.List, entry.Credential); old != nil && old.SignedIn != nil {
						account.SignedIn = old.SignedIn
					}
				}
				for _, model := range source.Models {
					if model.State == "error" {
						account.FailedSeats = append(account.FailedSeats, model.Seat)
					}
				}
				rows = append(rows, a.aiSubscriptionRow(account, snapshot, agents, accounts, now))
			}
		}
		return rows
	}
	for _, account := range ais.Accounts {
		if account.Billing == "subscription" {
			rows = append(rows, a.aiSubscriptionRow(account, snapshot, agents, accounts, now))
		}
	}
	return rows
}

// aiFreeRows are the free sources already set up (小浣熊, OpenCode, Qwen Code,
// WorkBuddy: heya's 号s billed free): shown so they can be turned
// off, tagged 免费, with no way to add one and no details page. From an older
// heya without 号s, none.
func (a *App) aiFreeRows(snapshot appstate.Snapshot, agents appstate.AgentsView, accounts appstate.AccountsView, now int64) []aiProviderRow {
	var rows []aiProviderRow
	for _, account := range snapshot.Team.AIs.Accounts {
		if account.Billing == "free" {
			row := a.aiSubscriptionRow(account, snapshot, agents, accounts, now)
			row.kind = providerFree
			// Signed in to in its own app, not in the terminal.
			if row.problem == locales.AiProvidersSignInTroubleTerminal() {
				row.problem = locales.AiProvidersSignInTrouble()
			}
			rows = append(rows, row)
		}
	}
	return rows
}

// aiSubscriptionRow is one 号's row.
func (a *App) aiSubscriptionRow(account heyaapi.AIAccount, snapshot appstate.Snapshot, agents appstate.AgentsView, accounts appstate.AccountsView, now int64) aiProviderRow {
	row := aiProviderRow{kind: providerSubscription, id: account.ID, name: accountName(account.Label), billing: account.Billing, off: account.Paused,
		status: aiModelsLine(account.Models), credential: account.Credential}
	for i := range account.Quota {
		quota := account.Quota[i]
		if quota.Window == "week" {
			row.week = &quota
		} else if row.resetsAt == nil && quota.ResetsAt != nil && *quota.ResetsAt > now {
			row.resetsAt = quota.ResetsAt
		}
		if quota.Used >= 100 && (quota.ResetsAt == nil || *quota.ResetsAt > now) {
			row.problem = locales.AiProvidersQuotaDone()
		}
	}
	agent, entry := aiAgentAccount(agents.Page, account.ID)
	if entry != nil {
		// Off when none of its entries is on, as the Agent page says: it is read again
		// right after the switch, /app/ais only later.
		pauses := make([]heyaapi.AgentPause, 0, len(account.Entries))
		row.off = true
		for _, id := range account.Entries {
			pauses = append(pauses, heyaapi.AgentPause{Target: "account:" + id})
			if agent, entry := aiAgentAccount(agents.Page, id); entry != nil && entry.On && agent.On {
				row.off = false
			}
		}
		row.busy = agents.Busy || !agent.On
		row.toggle = func(on bool) {
			for i := range pauses {
				pauses[i].Paused = !on
			}
			a.savePauses(agents, pauses)
		}
		if !agent.On {
			row.locked, row.openAgents = locales.AiProvidersAgentOff(agent.Label), a.showInactiveAgents
		}
	} else if agents.Page != nil {
		row.locked = locales.AiProvidersNoAccount()
	}
	// heya's sign-in; where it cannot tell, the account list's for its credential.
	signedIn, old := account.SignedIn, oldAccountFor(accounts.List, account.Credential)
	if signedIn == nil && old != nil {
		signedIn = old.SignedIn
	}
	a.aiProviderSignIn(&row, account.FailedSeats, signedIn, old, accounts, snapshot.SeatStatus)
	// Nothing wrong now that the row can see: the last fault met using it, if any; a lost sign-in offers 重新登录
	// where Heya can do it.
	if account.Fault != nil && row.problem == "" {
		aiRowFault(&row, account.Fault, account.Billing)
		if account.Fault.Kind == "auth" {
			a.aiOfferRelogin(&row, old, accounts)
		}
	}
	return row
}

// aiModelsShown is how many model names a subscription's line lists before 等 N 个.
const aiModelsShown = 4

// aiModelsLine is a 号's models on its line: heya's names, at most four, then
// 等 N 个 (N all of them).
func aiModelsLine(models []heyaapi.AIAccountItem) string {
	names := make([]string, 0, len(models))
	for _, model := range models {
		names = append(names, model.Label)
	}
	if len(names) > aiModelsShown {
		return locales.AiProvidersModelsMore(strings.Join(names[:aiModelsShown], locales.CommonListSeparator()), len(names))
	}
	return strings.Join(names, locales.CommonListSeparator())
}
