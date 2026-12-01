package main

import (
	"slices"
	"strings"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"
)

// The Agents settings' lanes pick their Agent in three steps, as New task does
//: maker → model → tier, over every tool's
// accounts in the catalog. Each tool/account gets its own labeled model row.
// Each pick is saved, so a model's row only shows its
// tiers and the pick waits for one.

// agentPickChoices are the catalog's models, one choice per account and model;
// the tiers are those switched on.
// For a lane (not the main chat), agents that only lead are left out: the server
// refuses them there. 改东西 also leaves out a model its account's source runs
// read-only: the server takes it, but the work could not be written (
// review). A source that cannot be paired leaves the model in, and the server's
// refusal is shown instead.
func (a *App) agentPickChoices(page heyaapi.AgentsPage, lane string, snapshot appstate.Snapshot) []pickChoice {
	var choices []pickChoice
	for _, agent := range page.Agents {
		if lane != "main" && agent.LeadOnly {
			continue
		}
		for _, account := range agent.Accounts {
			if !a.agentAccountConnected(agent, account) || account.ToolAccount != "" &&
				(lane == "main" || lane == "check" && !account.ReadOnlyOK || lane == "research" && !account.ReadOnlyOK && !account.TextResearch) {
				continue
			}
			adapter := ""
			if account.APIHost == "" {
				switch agent.ID {
				case "codex":
					adapter = "codex"
				case "claude-code":
					adapter = "claude"
				}
			}
			// Always identify the connection, even with one account and no tiers.
			label := kit.Fallback(agent.Label, agent.ID) + " · " + kit.Fallback(accountName(account.Label), account.ID)
			if account.Cost == "metered" {
				label += " · " + locales.AisMetered()
			}
			if slices.ContainsFunc(agent.Accounts, func(other heyaapi.AgentAccount) bool {
				return other.ID != account.ID && other.Label == account.Label
			}) {
				label += " (" + account.ID + ")"
			}
			for _, model := range account.Models {
				if lane == "change" && agentModelReadOnly(snapshot, agent, account, model) {
					continue
				}
				var tiers []string
				for _, pick := range agentModelPicks(agent, account, model) {
					if agentPickOn(agent, account, model, pick) {
						tiers = append(tiers, pick.Effort)
					}
				}
				off := len(tiers) == 0
				if len(tiers) == 1 && tiers[0] == "" {
					tiers = nil
				}
				maker := model.Maker
				if maker == "" {
					maker = guessMaker(model.ID, adapter)
				}
				match := claudeModel.FindStringSubmatch(strings.ToLower(model.ID))
				identity := account.Identity
				if lane == "main" {
					identity = ""
				} // Main chat offers each connection explicitly.
				choices = append(choices, pickChoice{identity: identity, native: agent.LeadOnly, account: agent.ID + "/" + account.ID, accountLabel: label, group: agent.ID + "/" + account.ID, mark: label,
					maker: maker, makerLabel: a.makerLabel(maker), model: model.ID, name: modelName(&model.ID, model.Label),
					latest: match != nil && match[2] == "", tiers: tiers, defaultTier: model.DefaultEffort, off: off})
			}
		}
	}
	return choices
}

// agentPickSteps is a lane's menu: the three steps, lit on the pick in use.
// Picks used already are not offered (another account of the model still is,
// codex-sol 评审); while busy, a pick does nothing.
func (a *App) agentPickSteps(c *ui.Context, page heyaapi.AgentsPage, snapshot appstate.Snapshot, key string, current heyaapi.AgentPick, open *bool, used func(heyaapi.AgentPick) bool, busy bool, save func(heyaapi.AgentPick)) {
	if a.agentConnectPanel(c, page, snapshot, key, current, open, used, busy, save) {
		return
	}
	if a.agentBrowse == nil {
		a.agentBrowse = map[string]*pickerBrowse{}
	}
	browse := a.agentBrowse[key]
	if browse == nil {
		browse = &pickerBrowse{}
		a.agentBrowse[key] = browse
	}
	at := pickAt{}
	if current.Agent != "" {
		at = pickAt{current.Agent + "/" + current.Account, current.Model, current.Effort}
	}
	lane := "main"
	if i := strings.IndexByte(key, ':'); i >= 0 {
		lane = key[i+1:]
	}
	choices := a.agentPickChoices(page, lane, snapshot)
	// Main's backups ( ④c1): one billed by use says so, and that Heya asks before it takes over; one not
	// private says it never takes over by itself (④c2: only a private backup does, for now).
	if key == "backup:main" {
		for i, choice := range choices {
			account := agentAccountOf(page, choice.account)
			if account != nil && account.Cost == "metered" {
				choices[i].mark += " · " + locales.AgentsMeteredBackupNote()
			}
			if account != nil && !account.Private {
				choices[i].mark += " · " + locales.AgentsNotPrivateBackupNote()
			}
		}
	}
	if used != nil {
		for i, choice := range choices {
			agent, account, _ := strings.Cut(choice.account, "/")
			pick := heyaapi.AgentPick{Agent: agent, Account: account, Model: choice.model}
			if len(choice.tiers) == 0 {
				choices[i].off = choice.off || used(pick)
				continue
			}
			choices[i].tiers = slices.DeleteFunc(slices.Clone(choice.tiers), func(tier string) bool {
				pick.Effort = tier
				return used(pick)
			})
			choices[i].off = choice.off || len(choices[i].tiers) == 0
		}
	}
	// One picker everywhere:
	// the shared one with search, makers, stars and tiers; no short list in front of it.
	pickSteps(c, browse, pickMenu{
		prefs:   a.modelPrefs, // already in Settings → AI: no 管理模型…
		choices: choices,
		at:      at,
		stage:   true,
		listH:   a.agentMenuListH,
		tier: func(tier string) string {
			if tier == "" {
				return locales.TaskModelDefault()
			}
			return effortLabel(tier)
		},
		pick: func(at pickAt, done bool) {
			if done {
				*open = false
			}
			agent, account, _ := strings.Cut(at.account, "/")
			pick := heyaapi.AgentPick{Agent: agent, Account: account, Model: at.model, Effort: at.tier}
			if busy || pick == current || !slices.Contains(agentChoices(page), pick) || used != nil && used(pick) {
				return
			}
			save(pick)
		},
	})
	a.agentConnectOptions(c, page, key, busy)
}

// agentAccountOf is an agent/account of the page ("agent/account"), nil when there is none.
func agentAccountOf(page heyaapi.AgentsPage, source string) *heyaapi.AgentAccount {
	agentID, accountID, _ := strings.Cut(source, "/")
	for _, agent := range page.Agents {
		if agent.ID != agentID {
			continue
		}
		for i := range agent.Accounts {
			if agent.Accounts[i].ID == accountID {
				return &agent.Accounts[i]
			}
		}
	}
	return nil
}

// closeAgentBrowse lets a closed menu open on the pick in use next time.
func (a *App) closeAgentBrowse(key string, open bool) {
	if !open && a.agentConnect != nil && a.agentConnect.key == key {
		a.closeAIAdd()
		a.agentConnect = nil
	}
	if browse := a.agentBrowse[key]; browse != nil && !open {
		browse.open = false
	}
}
