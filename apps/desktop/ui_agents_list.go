package main

import (
	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"
	"slices"
	"strings"
	"time"

	"github.com/egoist/mygo/ui"
)

// agentsListSegment is the tools, one row each; the tool chosen opens its
// details in place of the list, and the add panel unfolds under its title.
func (a *App) agentsListSegment(c *ui.Context, view appstate.AgentsView, snapshot appstate.Snapshot, accounts appstate.AccountsView, pageShown, pool bool) {
	p := kit.Colors(c.Theme().Dark)
	a.agentsNotices(c, accounts)
	if pageShown && a.agentsTool != "" {
		if tool := agentByID(view.Page, a.agentsTool); tool != nil {
			a.agentToolDetail(c, view, snapshot, accounts, *tool, pool)
			return
		}
		a.agentsTool = ""
	}
	ui.Row(c).Gap(8).AlignItems(ui.Center).Children(func() {
		ui.Text(c, locales.AgentsTools()).FontSize(kit.FontEmphasis).Bold().TextColor(p.InkStrong).Grow(1)
		// Filled, as 供应商 and 技能 heads' ＋ 添加 ( 细节普查 第 5 批).
		if accounts.List != nil && kit.PrimaryButton(c, locales.AccountsAddSource()).Clicked() {
			a.agentsAdding = !a.agentsAdding
		}
	})
	a.agentsSyncNote(c)
	// This Mac's accounts not read: said with 重试, as in the 添加供应商 dialog; none read at all, the
	// add panel waits for them.
	a.accountsReadNote(c, accounts, true)
	if a.agentsAdding && accounts.List != nil {
		a.agentConnectTools(c, view.Page, accounts.Working != "")
		a.agentAddPanel(c, accounts, accounts.Working != "")
	}
	if !pageShown {
		if pool {
			a.xhzPoolSection(c, snapshot.XhzPool)
		}
		return
	}
	if len(view.Page.Agents) == 0 {
		kit.TeamText(c, locales.AgentsEmpty())
	}
	active, inactive := agentToolGroups(snapshot, view.Page.Agents, a.now())
	rows := func(list []heyaapi.AgentRow) {
		for i, agent := range list {
			if i > 0 {
				kit.NavRule(c)
			}
			a.agentToolRow(c, view, snapshot, agent)
		}
	}
	if len(active) > 0 {
		kit.NavGroup(c, func() { rows(active) })
	}
	if len(inactive) > 0 {
		// A card row with a chevron, as Tasks' 更早的 fold: grey centred text
		// did not read as something to click.
		open := a.agentMenu("inactive")
		kit.NavGroup(c, func() {
			label := locales.AgentsInactive(len(inactive))
			fold := ui.ButtonBase(c).Label(label).FillWidth().Padding(10, 14).Children(func() {
				ui.Row(c).Gap(6).AlignItems(ui.Center).Grow(1).Children(func() {
					ui.Text(c, label).FontSize(kit.FontBody).TextColor(p.Ink2).SingleLine()
					ui.Spacer(c)
					chevron := "›"
					if *open {
						chevron = "⌄"
					}
					ui.Text(c, chevron).FontSize(kit.FontBody).TextColor(p.Ink3)
				})
			})
			if fold.Clicked() {
				*open = !*open
			}
			if *open {
				kit.NavRule(c)
				rows(inactive)
			}
		})
	}
	// Before there is a direct row, a grey line says how one comes (第 7 屏).
	if !agentsHaveNative(view.Page.Agents) {
		ui.Text(c, locales.AgentsNativeNote(aiAgentName("native-api"))).FontSize(kit.FontBody).TextColor(p.Ink3).LineHeight(1.5).Pretty()
	}
	if pool {
		if !a.anyAgentHasXhz(snapshot, view.Page.Agents) {
			a.xhzPoolSection(c, snapshot.XhzPool)
		}
	}
}

// agentsHaveNative says the Agent page has the direct row: the tool that only
// leads (Heya 直连, heya's claude-api).
func agentsHaveNative(agents []heyaapi.AgentRow) bool {
	for _, agent := range agents {
		if agent.LeadOnly || agent.ID == "claude-api" {
			return true
		}
	}
	return false
}

// agentTasksInUse is how many tasks name one of the tool's accounts: the
// task:<id> uses /api/accounts lists under each account (the ones that keep
// it from being deleted), each task once.
func agentTasksInUse(agent heyaapi.AgentRow, list *heyaapi.AccountsResponse) int {
	tasks := map[string]bool{}
	for _, account := range agent.Accounts {
		if old := oldAccountFor(list, account.Credential); old != nil {
			for _, seat := range old.Seats {
				if strings.HasPrefix(seat.Name, "task:") {
					tasks[seat.Name] = true
				}
			}
		}
	}
	return len(tasks)
}

// agentDefaultModel is the model the tool goes with: the first account that
// names one, by the catalog's default. 未核实 when no account names one, and
// "" when the default named is not among the account's models: the summary
// then leaves the default out rather than show an internal id.
func agentDefaultModel(agent heyaapi.AgentRow) string {
	for _, account := range agent.Accounts {
		if account.Default == "" {
			continue
		}
		base := strings.SplitN(account.Default, "@", 2)[0]
		for _, model := range account.Models {
			pick := heyaapi.AgentPick{Agent: agent.ID, Account: account.ID, Model: model.ID}
			if pick.ModelKey() == base {
				if model.AliasOf != "" {
					for _, target := range account.Models {
						if target.ID == model.AliasOf {
							return target.Label
						}
					}
				}
				return model.Label
			}
		}
		return ""
	}
	return locales.CommonUnverified()
}

func agentSummary(agent heyaapi.AgentRow) string {
	names := make([]string, 0, len(agent.Accounts))
	for _, account := range agent.Accounts {
		names = append(names, accountName(account.Label))
	}
	text := strings.Join(names, locales.CommonListSeparator())
	if model := agentDefaultModel(agent); model != "" {
		return locales.AgentsNamedSummary(text, model)
	}
	return text
}

// agentRowLine is the tool row's small line: the summary, then how many
// tasks use it when any do (第 7 屏「· 3 个任务在用」).
func agentRowLine(agent heyaapi.AgentRow, list *heyaapi.AccountsResponse) string {
	text := agentSummary(agent)
	if n := agentTasksInUse(agent, list); n > 0 {
		if text == "" {
			return locales.AgentsTasksInUse(n)
		}
		return text + " · " + locales.AgentsTasksInUse(n)
	}
	return text
}

// agentProblems says what is surely wrong with a tool, from the answers that
// say so. An answer that does not know (null) is left out rather than shown
// as a problem; a default model nobody named reads 未核实.
func agentProblems(snapshot appstate.Snapshot, agent heyaapi.AgentRow, now time.Time) []string {
	var out []string
	if agent.Installed != nil && !*agent.Installed {
		out = append(out, locales.AgentsNotInstalled())
	}
	if agent.SignedIn != nil && !*agent.SignedIn {
		out = append(out, locales.AgentsSignedOut())
	}
	if !agent.On {
		out = append(out, locales.AisPaused())
	}
	if agentQuotaDone(snapshot, agent, now) {
		out = append(out, locales.AgentsQuotaDone())
	}
	return out
}

// A tool is exhausted only when every enabled account has a current exhausted window.
func agentQuotaDone(snapshot appstate.Snapshot, agent heyaapi.AgentRow, at time.Time) bool {
	enabled := 0
	now := at.UnixMilli()
	for _, account := range agent.Accounts {
		if !account.On {
			continue
		}
		enabled++
		source := agentSourceFor(snapshot.Team.AIs, agent, account)
		done := false
		if source != nil {
			for _, quota := range source.Quota {
				if quota.Used >= 100 && (quota.ResetsAt == nil || *quota.ResetsAt > now) {
					done = true
					break
				}
			}
		}
		if !done {
			return false
		}
	}
	return enabled > 0
}

// agentToolRow is one tool in the list: its name, the accounts and the
// model it goes with, what is surely wrong with it, then › and its switch. The
// row opens the tool's details; the switch turns the whole tool on and off.
func (a *App) agentToolRow(c *ui.Context, view appstate.AgentsView, snapshot appstate.Snapshot, agent heyaapi.AgentRow) {
	p := kit.Colors(c.Theme().Dark)
	ui.Row(c).Gap(10).AlignItems(ui.Center).Padding(8, 14).FillWidth().Children(func() {
		row := ui.ButtonBase(c).Label(locales.AgentsToolDetails(agent.Label)).Grow(1)
		row.Children(func() {
			ui.Row(c).Gap(10).AlignItems(ui.Center).FillWidth().Children(func() {
				ui.Column(c).Grow(1).Shrink(1).Basis(0).Gap(2).Children(func() {
					ui.Text(c, agent.Label).FontSize(kit.FontBody).Bold().TextColor(p.InkStrong).SingleLine()
					ui.Text(c, agentRowLine(agent, a.state.AccountsView().List)).FontSize(kit.FontCaption).TextColor(p.Ink3).LineHeight(1.4).Pretty()
					if problems := agentProblems(snapshot, agent, a.now()); len(problems) > 0 {
						ui.Text(c, strings.Join(problems, " · ")).FontSize(kit.FontCaption).TextColor(p.Amber).LineHeight(1.4).Pretty()
					}
				})
				ui.Text(c, "›").FontSize(kit.FontBody).TextColor(p.Ink3)
			})
		})
		if row.Clicked() {
			a.agentsTool = agent.ID
			if agent.ID == "agy" {
				a.aiUsage.Wanted(true)
			}
		}
		on := agent.On
		ui.Switch(c, &on).Label(locales.AgentsToolToggle(agent.Label)).Disabled(view.Busy).OnChange(func() {
			a.savePause(view, "agent:"+agent.ID, !on)
		})
	})
}

// Unknown installation/quota is not evidence that a tool is unavailable.
func agentToolGroups(snapshot appstate.Snapshot, agents []heyaapi.AgentRow, now time.Time) (active, inactive []heyaapi.AgentRow) {
	for _, agent := range agents {
		if !agent.On || agent.Installed != nil && !*agent.Installed || agentQuotaDone(snapshot, agent, now) {
			inactive = append(inactive, agent)
		} else {
			active = append(active, agent)
		}
	}
	return
}

// agentsSyncNote says the switches here follow on the owner's other computers: only
// with one that takes them, read as the task page's computer chip reads them.
func (a *App) agentsSyncNote(c *ui.Context) {
	v := &a.computers
	wait := computersEvery - a.now().Sub(v.askedAt)
	if v.askedAt.IsZero() || wait <= 0 {
		a.refreshComputers()
		wait = computersEvery
	}
	c.After(max(wait, time.Second))
	// Only those that say they take switches (pause-sync-v1): an older heya is sent none (review  v4).
	var names []string
	for _, peer := range peerComputers(v.list) {
		if peer.Reading != nil && slices.Contains(peer.Reading.Status.Features, "pause-sync-v1") {
			names = append(names, peer.Name)
		}
	}
	if len(names) == 0 {
		return
	}
	ui.Text(c, locales.AgentsSyncNote(strings.Join(names, locales.CommonListSeparator()))).FontSize(kit.FontBody).TextColor(kit.Colors(c.Theme().Dark).Ink3).LineHeight(1.5)
}
