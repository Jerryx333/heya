package main

import (
	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"
)

// A tool's details: its switch and name, then one rounded card per
// account with the account's own ⋯ menu, its quota and its models. It opens
// in place of the tools list, under the Agent › tool breadcrumb.

func (a *App) agentToolDetail(c *ui.Context, view appstate.AgentsView, snapshot appstate.Snapshot, accounts appstate.AccountsView, agent heyaapi.AgentRow, pool bool) {
	p := kit.Colors(c.Theme().Dark)
	ui.Row(c).Gap(10).AlignItems(ui.Center).FillWidth().Children(func() {
		if kit.AccentTextButton(c, locales.SettingsNavAgents()).FontSize(kit.FontBody).Label(locales.AgentsBack()).Clicked() {
			a.agentsTool = ""
		}
		ui.Text(c, "›").TextColor(p.Ink3)
		ui.Text(c, agent.Label).FontSize(kit.FontSection).Bold().TextColor(p.InkStrong).SingleLine().Grow(1).Shrink(1)
		ui.Text(c, locales.AgentsWholeTool()).FontSize(kit.FontCaption).TextColor(p.Ink2)
		on := agent.On
		ui.Switch(c, &on).Label(locales.AgentsToolToggle(agent.Label)).Disabled(view.Busy).OnChange(func() {
			a.savePause(view, "agent:"+agent.ID, !on)
		})
	})
	if len(agent.Accounts) == 0 {
		kit.TeamText(c, locales.AgentsToolNoAccounts())
	}
	if agent.ID == "agy" && len(agent.Accounts) > 0 {
		a.aiUsage.Wanted(false)
	}
	drawn := map[string]bool{}
	for _, account := range agent.Accounts {
		old := oldAccountFor(accounts.List, account.Credential)
		source := agentSourceFor(snapshot.Team.AIs, agent, account)
		showSource := source != nil && (source.Kind != "tool" || !drawn[source.ID])
		if source != nil {
			drawn[source.ID] = true
		}
		a.agentAccountCard(c, view, snapshot, accounts, agent, account, old, source, showSource)
	}
	kit.TeamText(c, locales.AgentsModelHint())
	if pool && a.agentHasXhz(snapshot, agent) {
		a.xhzPoolSection(c, snapshot.XhzPool)
	}
}

// agentAccountCard is one account: its name and kind on top with the
// ⋯ menu and its switch, then quota, the credits word and its models. Accounts
// and models sit on their own card, not on the group's second ground (
// used to inset them there).
func (a *App) agentAccountCard(c *ui.Context, view appstate.AgentsView, snapshot appstate.Snapshot, accounts appstate.AccountsView, agent heyaapi.AgentRow, account heyaapi.AgentAccount, old *heyaapi.Account, source *heyaapi.AISource, showSource bool) {
	p := kit.Colors(c.Theme().Dark)
	busy := view.Busy || accounts.Working != ""
	signing := accounts.List != nil && accounts.List.Login != nil && accounts.List.Login.State == "running"
	ink := p.InkStrong
	if !agent.On || !account.On {
		ink = p.Ink3
	}
	ui.Column(c).FillWidth().Gap(7).Padding(12, 14).Radius(kit.RadiusBox).Border(1, p.Line).Background(p.Card).Children(func() {
		ui.Row(c).Gap(10).AlignItems(ui.Center).FillWidth().Children(func() {
			ui.Row(c).Grow(1).Shrink(1).Basis(0).Gap(8).AlignItems(ui.Center).Children(func() {
				ui.Text(c, accountName(account.Label)).FontSize(kit.FontBody).Bold().TextColor(ink).SingleLine().Shrink(1)
				costInk := p.Ink2
				if account.Cost == "metered" || account.Cost == "credits" {
					costInk = p.Amber
				}
				agentBadge(c, agentBilling(account.Cost), costInk, costInk.Alpha(0.12))
				signed := agent.SignedIn
				if old != nil {
					signed = old.SignedIn
				}
				if signed != nil {
					status, statusInk := locales.AgentsSignedOut(), p.Ink3
					if *signed {
						status, statusInk = locales.AccountsLocalSignedIn(), p.Online
						if agent.ID == "agy" {
							statusInk = p.Ink2
						}
					}
					agentBadge(c, status, statusInk, statusInk.Alpha(0.12))
				}
				if !account.On {
					ui.Text(c, locales.AisPaused()).FontSize(kit.FontCaption).TextColor(p.Ink3).SingleLine()
				}
			})
			if old != nil {
				a.aiAccountMenu(c, *old, busy || signing && accounts.List.Login.Name == old.Name, signing)
			}
			if account.ToolAccount != "" && kit.CompactOutlineButton(c, locales.CommonDelete()).Disabled(busy).Clicked() {
				a.confirmAccount(heyaapi.Account{Name: account.ToolAccount, Label: account.Label}, "remove",
					locales.AisDeleteSource(), locales.AisDeleteDetail(), locales.CommonDelete())
			}
			on := account.On
			ui.Switch(c, &on).Label(locales.AgentsAccountToggle(accountName(account.Label))).Disabled(view.Busy || !agent.On).OnChange(func() {
				a.savePause(view, "account:"+agent.ID+"/"+account.ID, !on)
			})
		})
		if old != nil {
			a.aiAccountRename(c, *old, busy)
			a.aiAccountNotes(c, *old)
		}
		if agent.ID == "agy" {
			a.agentAgyQuota(c, account.ID)
		} else if source != nil && showSource {
			for _, quota := range source.Quota {
				a.agentQuota(c, quota, source.QuotaAt)
			}
		}
		if account.ToolAccount != "" && !account.ReadOnlyOK {
			switch {
			case account.ToolKind == "app" && agent.ID == "doubao":
				kit.TeamText(c, locales.AgentsAppTextOnly())
			case account.ToolKind == "app":
				kit.TeamText(c, locales.AgentsAppDispatchOnly())
			default:
				kit.TeamText(c, locales.AgentsQwenDispatchOnly())
			}
		}
		if account.APIHost != "" {
			kit.TeamText(c, account.APIHost)
		}
		kit.NavRule(c)
		agentModelColumns(c)
		enabled := agent.On && account.On
		for _, model := range agentVisibleModels(account.Models) {
			kit.NavRule(c)
			a.agentModelRow(c, view, snapshot, agent, account, model, source, enabled)
		}
	})
}

// agentModelColumns is the head over agentModelRow's four columns.
func agentModelColumns(c *ui.Context) {
	p := kit.Colors(c.Theme().Dark)
	ui.Row(c).FillWidth().Gap(10).Padding(6, 0).Children(func() {
		ui.Text(c, locales.AgentsModelColumn()).FontSize(kit.FontCaption).TextColor(p.Ink3).Grow(1).Basis(0)
		ui.Text(c, locales.AgentsEffortColumn()).FontSize(kit.FontCaption).TextColor(p.Ink3).Width(80)
		ui.Text(c, locales.AgentsUsageColumn()).FontSize(kit.FontCaption).TextColor(p.Ink3).Width(200)
		ui.Text(c, locales.AgentsSwitchColumn()).FontSize(kit.FontCaption).TextColor(p.Ink3).Width(66)
	})
}

// agentModelRow aligns model, default effort, usage and switch in four columns
//. The model name and trailing menu open the seat actions.
func (a *App) agentModelRow(c *ui.Context, view appstate.AgentsView, snapshot appstate.Snapshot, agent heyaapi.AgentRow, account heyaapi.AgentAccount, model heyaapi.AgentModel, source *heyaapi.AISource, enabled bool) {
	p := kit.Colors(c.Theme().Dark)
	base := heyaapi.AgentPick{Agent: agent.ID, Account: account.ID, Model: model.ID}
	ink := p.Ink
	if !enabled || !model.On {
		ink = p.Ink3
	}
	text := model.Label
	seat := agentSeatFor(snapshot, source, model, account.Models)
	ui.Row(c).Gap(10).AlignItems(ui.Center).FillWidth().Padding(7, 0).Children(func() {
		name := ui.ButtonBase(c).Label(locales.AgentsModelRowActions(model.Label)).Grow(1).Shrink(1).Basis(0)
		if seat == nil {
			name.Tooltip(locales.AgentsNoModelSeat())
		}
		name.Children(func() {
			ui.Row(c).FillWidth().Gap(6).AlignItems(ui.Center).Children(func() {
				ui.Text(c, text).FontSize(kit.FontBody).TextColor(ink).SingleLine()
				for _, alias := range account.Models {
					if alias.ID != model.ID && agentRowModelID(account.Models, alias.ID) == model.ID {
						ui.Text(c, locales.AgentsAliasFollows(alias.ID)).FontSize(kit.FontCaption).TextColor(p.Ink3).SingleLine()
					}
				}
			})
		})
		if name.Clicked() && seat != nil {
			*a.agentMenu("card:model:" + seat.Name) = true
		}
		a.agentEffortMenu(c, view, snapshot, agent, account, model, seat, enabled)
		ui.Row(c).Width(200).Gap(5).AlignItems(ui.Center).Children(func() {
			if !enabled || !model.On {
				ui.Text(c, locales.AgentsModelOff()).FontSize(kit.FontCaption).TextColor(p.Ink3)
				return
			}
			parts, count := agentUsageParts(view.Page, snapshot, base, source)
			for _, part := range parts {
				agentBadge(c, part, p.Accent, p.AccentSoft)
			}
			if count > 0 {
				ui.Box(c).Size(7, 7).Radius(3.5).Background(p.Online).Shrink(0) // a dot drawn, not a 9-point text (统一设计稿)
				ui.Text(c, locales.AgentsRunningCount(count)).FontSize(kit.FontCaption).TextColor(p.Online)
			}
		})
		ui.Row(c).Width(66).Gap(2).AlignItems(ui.Center).Children(func() {
			on := enabled && model.On
			ui.Switch(c, &on).Label(locales.AgentsModelToggle(model.Label)).Disabled(view.Busy || !enabled).OnChange(func() {
				a.savePauses(view, agentRowPauses(account, model, base, on))
			})
			if seat != nil {
				a.agentModelMenu(c, snapshot, *seat, model.Label)
			} else {
				// Keep the action column consistent when no seat can run these actions.
				ui.ButtonBase(c).Label(locales.AgentsModelMenuLabel(model.Label)).Disabled(true).Padding(2, 8).Radius(kit.RadiusControl).Children(func() {
					ui.Text(c, "⋯").FontSize(kit.FontBody).TextColor(p.Ink3)
				})
			}
		})
	})
}

// agentModelMenu is a model row's ⋯ menu: chat with the seat, or start
// a task on it. Changing the model is not here (2026-11-23): the
// model picker does that.
func (a *App) agentModelMenu(c *ui.Context, snapshot appstate.Snapshot, seat heyaapi.Seat, model string) {
	key := "model:" + seat.Name
	label := locales.AgentsModelMenuLabel(model)
	chip, open := a.agentCardMenu(c, key, label)
	kit.ChipMenu(c, chip, open, func() {
		if seat.CanMain {
			current := snapshot.MainSeat != nil && snapshot.MainSeat.Seat == seat.Name
			text := locales.SeatRolesChat()
			if current {
				text = locales.SeatRolesCurrentChat()
			}
			if kit.AgentMenuItemTip(c, text, locales.AgentsChatAs(model), locales.SeatRolesHandoff(), current || aiPaused(snapshot, seat.Name)) && !current {
				*open = false
				a.selectChat()
				a.showMain() // from the Settings window
				ctx, name := a.context(), seat.Name
				a.run(func() { _, _ = a.state.Send(ctx, "/seat "+name) })
			}
		}
		if seat.CanLead && kit.AgentMenuItemTip(c, locales.SeatRolesNewTask(), locales.AgentsNewTaskAs(model), locales.SeatRolesLead(), aiPaused(snapshot, seat.Name)) {
			*open = false
			a.selectNew()
			a.showMain()
			a.newSeat = seat.Name
			a.focusNew = true
		}
	})
}

// agentCardMenu is a card's ⋯ menu: the chip and whether it is open. The label
// names what the menu acts on, so two cards' menus are told apart.
func (a *App) agentCardMenu(c *ui.Context, key, label string) (ui.Element, *bool) {
	return a.dotsMenu(c, "card:"+key, label)
}

// dotsMenu is a ⋯ chip that opens the menu kept under key, lit while open or
// hovered; label names it for assistive technology and tests.
func (a *App) dotsMenu(c *ui.Context, key, label string) (ui.Element, *bool) {
	p := kit.Colors(c.Theme().Dark)
	open := a.agentMenu(key)
	chip := ui.ButtonBase(c).Label(label).Tooltip(label).Padding(2, 8).Radius(kit.RadiusControl)
	if *open || chip.Hovered() {
		chip.Background(p.Card2)
	}
	chip.Children(func() { ui.Text(c, "⋯").FontSize(kit.FontBody).TextColor(p.Ink2) })
	if chip.Clicked() {
		*open = !*open
	}
	return chip, open
}
