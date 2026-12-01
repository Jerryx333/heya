//go:build js && wasm

package demo

import (
	"fmt"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/locales"
	"slices"
	"strings"
)

// agentsRoute keeps the website's settings editable, entirely in memory.
func (s *Server) agentsRoute(q req) (int, any, bool) {
	if s.w.agents == nil {
		page := demoAgents()
		s.w.agents = &page
	}
	page := s.w.agents
	if q.Method == "GET" {
		return 200, page, false
	}
	var change heyaapi.AgentsChange
	if !q.decode(&change) {
		return 400, map[string]string{"error": "invalid"}, false
	}
	if change.Rev != page.Rev {
		return 409, map[string]string{"error": "Conflict"}, false
	}
	if change.Main != nil {
		page.Team.Main = *change.Main
	}
	for lane, plan := range change.Lanes {
		page.Team.Hand[lane] = plan
	}

	for _, pick := range change.Defaults {
		for i := range page.Agents {
			agent := &page.Agents[i]
			for j := range agent.Accounts {
				account := &agent.Accounts[j]
				if agent.ID == pick.Agent && account.ID == pick.Account {
					account.Default = pick.ModelKey()
				}
			}
		}
	}
	for _, pause := range change.Pauses {
		demoPause(page, pause)
	}
	page.Rev = fmt.Sprint(s.w.version + 1)
	page.Team.Rev = page.Rev
	return 200, page, true
}
func demoPause(page *heyaapi.AgentsPage, pause heyaapi.AgentPause) {
	switch {
	case strings.HasPrefix(pause.Target, "agent:"):
		id := strings.TrimPrefix(pause.Target, "agent:")
		for i := range page.Agents {
			if page.Agents[i].ID == id {
				page.Agents[i].On = !pause.Paused
			}
		}
	case strings.HasPrefix(pause.Target, "account:"):
		agent, account, ok := strings.Cut(strings.TrimPrefix(pause.Target, "account:"), "/")
		if !ok {
			return
		}
		for i := range page.Agents {
			for j := range page.Agents[i].Accounts {
				if page.Agents[i].ID == agent && page.Agents[i].Accounts[j].ID == account {
					page.Agents[i].Accounts[j].On = !pause.Paused
				}
			}
		}
	case strings.HasPrefix(pause.Target, "model:"):
		key := strings.TrimPrefix(pause.Target, "model:")
		base := key
		if at := strings.Index(key, "@"); at >= 0 {
			base = key[:at]
		}
		for i := range page.Agents {
			for j := range page.Agents[i].Accounts {
				for k := range page.Agents[i].Accounts[j].Models {
					model := &page.Agents[i].Accounts[j].Models[k]
					pick := heyaapi.AgentPick{Agent: page.Agents[i].ID, Account: page.Agents[i].Accounts[j].ID, Model: model.ID}
					if pick.Key() != base {
						continue
					}
					if pause.Paused {
						if !slices.Contains(model.PausedPicks, key) {
							model.PausedPicks = append(model.PausedPicks, key)
						}
					} else {
						model.PausedPicks = slices.DeleteFunc(model.PausedPicks, func(item string) bool { return item == key })
					}
					model.On = !slices.Contains(model.PausedPicks, base)
				}
			}
		}
	}
}
func demoAgents() heyaapi.AgentsPage {
	page := heyaapi.AgentsPage{Rev: "demo", Labels: map[string]string{}, Team: heyaapi.AgentTeam{Rev: "demo", Hand: map[string]heyaapi.AgentLane{}}}
	for i, seat := range demoSeats().Seats {
		effort := ""
		if seat.Effort != nil {
			effort = *seat.Effort
		}
		pick := heyaapi.AgentPick{Agent: seat.Name, Account: "subscription", Model: *seat.Model, Effort: effort}
		model := heyaapi.AgentModel{ID: pick.Model, Label: pick.Model, DefaultEffort: effort, On: true}
		account := heyaapi.AgentAccount{ID: pick.Account, Credential: seat.Name, Label: locales.AisSubscription(), Cost: "subscription", Private: true, Trusted: true, On: true, Default: pick.ModelKey(), Models: []heyaapi.AgentModel{model}}
		page.Agents = append(page.Agents, heyaapi.AgentRow{ID: seat.Name, Label: seat.Label, On: true, Accounts: []heyaapi.AgentAccount{account}})
		base := pick
		base.Effort = ""
		page.Labels[base.Key()] = seat.Label + " · " + account.Label + " · " + model.Label
		if i == 0 {
			page.Team.Main = pick
		}
	}
	for _, lane := range []string{"change", "check", "research"} {
		page.Team.Hand[lane] = heyaapi.AgentLane{Primary: heyaapi.AgentAssignment{Kind: "self"}, Backups: []heyaapi.AgentPick{}}
	}
	return page
}
