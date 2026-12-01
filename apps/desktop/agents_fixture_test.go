package main

import (
	"context"
	"heya/apps/desktop/internal/heyaapi"
	"strings"
)

// fillAgentsFromLegacy builds a catalog page from the legacy source fixture,
// so tests that used to drive the old AI 来源 page can drive the Agent page
// that replaced it. The source list stays the authority for labels,
// models and seats; each source is given the tool/account ids the active
// catalog uses (「agent/account」, as src/agents/roster.ts lists them), with
// the account id the catalog key (「default」 for one account, shared by two
// tools) and the credential the name /api/accounts lists. Pairing itself is
// tested on hand-written active-shaped data, not through this helper.
func fillAgentsFromLegacy(api *testAPI) {
	ais, _ := api.AIs(context.Background())
	ais.Accounts = nil // heya's 号s follow the rewritten sources (the fake makes them on each read)
	accounts, _ := api.Accounts(context.Background())
	policy, _ := api.Team(context.Background())
	d := api.agentsData()
	d.mu.Lock()
	defer d.mu.Unlock()
	d.getErr = nil
	page := heyaapi.AgentsPage{Rev: "legacy-rev", Labels: map[string]string{}}
	page.Team.Rev = page.Rev
	seats := map[string]heyaapi.Seat{}
	for _, seat := range api.seats.Seats {
		seats[seat.Name] = seat
	}
	accountFor := func(name string) *heyaapi.Account {
		for i := range accounts.Accounts {
			if accounts.Accounts[i].Name == name {
				return &accounts.Accounts[i]
			}
		}
		return nil
	}
	pickForSeat := map[string]heyaapi.AgentPick{}
	taken := map[string]bool{}
	for i := range ais.Sources {
		source := &ais.Sources[i]
		// The active catalog's account id is the key in the tool's account map,
		// usually 「default」, and two tools share it. The credential is the name
		// GET /api/accounts lists: an account source carries it, a free tool does
		// not. Keeping them apart here is what the pairing tests read.
		agentID, accountID, credential := source.ID, "default", ""
		if id, ok := strings.CutPrefix(source.ID, "account:"); ok {
			agentID, credential = id, id
		} else if id, ok := strings.CutPrefix(source.ID, "tool:"); ok {
			agentID = id
		} else if at := strings.IndexByte(source.ID, '/'); at > 0 {
			agentID, accountID = source.ID[:at], source.ID[at+1:]
		}
		for taken[agentID] {
			agentID += "-2"
		}
		taken[agentID] = true
		source.ID = agentID + "/" + accountID
		// The active catalog lists every paired source as an account; the legacy
		// fixture's 「tool」 kind does not exist in real answers.
		source.Kind = "account"
		account := heyaapi.AgentAccount{ID: accountID, Label: accountID, On: !source.Paused}
		if credential != "" {
			old := accountFor(credential)
			if old != nil {
				account.Label, account.Private, account.Trusted = old.Label, true, true
				// A local CLI sign-in is not a credential, so it carries none.
				if !old.Local {
					account.Credential = credential
				}
			} else {
				account.Label = source.Label
				account.Credential = credential
			}
		}
		if len(source.Models) > 0 && source.Models[0].Cost != nil {
			account.Cost = *source.Models[0].Cost
		}
		for _, listed := range source.Models {
			id := listed.Seat
			if seat, ok := seats[listed.Seat]; ok && seat.Model != nil && *seat.Model != "" {
				id = *seat.Model
			}
			model := heyaapi.AgentModel{ID: id, Label: listed.Label, On: !listed.Paused}
			if seat, ok := seats[listed.Seat]; ok {
				model.DefaultEffort = deref(seat.Effort)
				for _, option := range seatModelOptions(api.seats.Models, seat) {
					if option.ID == id {
						model.Efforts = option.Efforts
					}
				}
			}
			account.Models = append(account.Models, model)
			pick := heyaapi.AgentPick{Agent: agentID, Account: accountID, Model: id}
			page.Labels[pick.Key()] = listed.Label
			if _, ok := pickForSeat[listed.Seat]; !ok {
				pickForSeat[listed.Seat] = pick
			}
		}
		if len(account.Models) > 0 {
			account.Default = (heyaapi.AgentPick{Model: account.Models[0].ID, Effort: account.Models[0].DefaultEffort}).ModelKey()
		}
		page.Agents = append(page.Agents, heyaapi.AgentRow{ID: agentID, Label: source.Label, On: !source.Paused, Accounts: []heyaapi.AgentAccount{account}})
	}
	pickOf := func(seat string) *heyaapi.AgentPick {
		pick, ok := pickForSeat[seat]
		if !ok {
			return nil
		}
		return &pick
	}
	for _, agent := range page.Agents {
		for _, account := range agent.Accounts {
			if len(account.Models) > 0 {
				page.Team.Main = heyaapi.AgentPick{Agent: agent.ID, Account: account.ID, Model: account.Models[0].ID}
			}
		}
	}
	page.Team.Hand = map[string]heyaapi.AgentLane{}
	hand := func(lane string) heyaapi.AgentLane {
		var picks []heyaapi.AgentPick
		for _, seat := range policy.Fallback[lane] {
			if pick := pickOf(seat); pick != nil {
				picks = append(picks, *pick)
			}
		}
		if len(picks) == 0 {
			return heyaapi.AgentLane{Primary: heyaapi.AgentAssignment{Kind: "self"}, Backups: []heyaapi.AgentPick{}}
		}
		return heyaapi.AgentLane{Primary: heyaapi.AgentAssignment{Kind: "pick", Pick: &picks[0]}, Backups: picks[1:]}
	}
	page.Team.Hand["change"] = hand("write")
	page.Team.Hand["check"] = hand("review")
	page.Team.Hand["research"] = hand("draft")
	d.page = page
	// AIs() hands back a copy; keep the rewritten ids where the fake reads them.
	td := api.teamData()
	td.mu.Lock()
	td.ais = &ais
	td.mu.Unlock()
}

func agentPageForTest(api *testAPI) heyaapi.AgentsPage {
	d := api.agentsData()
	d.mu.Lock()
	defer d.mu.Unlock()
	return d.page
}
