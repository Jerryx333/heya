package main

import (
	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/locales"
	"strings"
)

// The server groups accounts by secret reader, preserving the first account for old clients.
func (a *App) aiLegacyProviderRow(snapshot appstate.Snapshot, agents appstate.AgentsView, accounts appstate.AccountsView, providers appstate.ProvidersView, legacy heyaapi.AILegacyProvider) aiProviderRow {
	members := legacy.Accounts
	if len(members) == 0 {
		members = []heyaapi.AILegacyProvider{legacy}
	}
	row := aiProviderRow{kind: providerLegacy, id: legacy.Account, name: legacy.Label, off: true, busy: agents.Busy || accounts.Working != "" || providers.Working != ""}
	var names, oldNames []string
	var pauses []heyaapi.AgentPause
	offCount := 0
	blocked := false
	var entries []string // its catalog entries, for its 号's last fault
	for _, member := range members {
		name := aiAgentName(member.Agent)
		found := false
		for _, n := range names {
			if n == name {
				found = true
			}
		}
		if !found {
			names = append(names, name)
		}
		if agent, account := aiAgentAccountByCredential(agents.Page, member.Account); account != nil {
			row.billing = aiSourceBilling(snapshot.Team.AIs, agent.ID+"/"+account.ID)
			entries = append(entries, agent.ID+"/"+account.ID)
			off := !account.On || !agent.On
			row.off = row.off && off
			if off {
				offCount++
			}
			pauses = append(pauses, heyaapi.AgentPause{Target: "account:" + agent.ID + "/" + account.ID})
			if !agent.On {
				row.locked, row.openAgents = locales.AiProvidersAgentOff(agent.Label), a.showInactiveAgents
				blocked = blocked || len(members) == 1
			}
		} else if old := oldAccountFor(accounts.List, member.Account); old != nil {
			row.off = row.off && old.Disabled
			if old.Disabled {
				offCount++
			}
			oldNames = append(oldNames, old.Name)
		} else {
			row.off = false
			if agents.Page != nil && accounts.List != nil {
				if len(members) == 1 {
					blocked = true
					row.locked = locales.AiProvidersLegacyNoAccount()
				} else {
					if row.problem != "" {
						row.problem += " · "
					}
					row.problem += member.Account + ": " + locales.AiProvidersLegacyNoAccount()
				}
			}
		}
	}
	row.status = locales.AiProvidersLegacyFor(strings.Join(names, locales.CommonListSeparator()))
	if offCount > 0 && offCount < len(members) {
		row.status += " · " + locales.AiProvidersPartlyOff()
	}
	row.busy = row.busy || blocked
	if providers.FailedID == legacy.Account {
		if row.problem != "" {
			row.problem += " · "
		}
		row.problem += providers.Failed
	}
	if !blocked {
		row.toggle = func(on bool) {
			change := heyaapi.AgentsChange{}
			if agents.Page != nil {
				change.Rev = agents.Page.Rev
			}
			for _, pause := range pauses {
				pause.Paused = !on
				change.Pauses = append(change.Pauses, pause)
			}
			ctx := a.context()
			a.run(func() { a.state.SetLegacyProviderDisabled(ctx, legacy.Account, oldNames, change, !on) })
		}
	}
	aiRowFault(&row, aiFaultFor(snapshot.Team.AIs, entries...), row.billing)
	return row
}
