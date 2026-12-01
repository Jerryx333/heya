package main

import (
	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"

	"github.com/egoist/mygo/ui"
)

// The row edits its matching seat, preserving the seat's model and account defaults.
func (a *App) agentEffortMenu(c *ui.Context, view appstate.AgentsView, snapshot appstate.Snapshot, agent heyaapi.AgentRow, account heyaapi.AgentAccount, model heyaapi.AgentModel, seat *heyaapi.Seat, enabled bool) {
	p := kit.Colors(c.Theme().Dark)
	pick := heyaapi.AgentPick{Agent: agent.ID, Account: account.ID, Model: model.ID, Effort: model.DefaultEffort}
	if seat != nil {
		pick.Effort = deref(seat.Effort)
	}

	text := locales.TaskModelDefault()
	if seat == nil {
		text = "—"
	} else if pick.Effort != "" {
		text = effortLabel(pick.Effort)
	}
	open := a.agentMenu("effort:" + pick.Key())
	chip := ui.ButtonBase(c).Width(80).Padding(4, 6).Radius(kit.RadiusControl).Border(1, p.Line).Background(p.Card).Disabled(seat == nil || snapshot.SeatSwitching != "" || view.Busy || !enabled || !model.On || len(agentEfforts(model)) == 0).Label(locales.AgentsEffortChoose(model.Label))
	if seat == nil {
		chip.Tooltip(locales.AgentsNoModelSeat())
	}
	chip.Children(func() {
		ui.Row(c).FillWidth().Children(func() {
			ui.Text(c, text).FontSize(kit.FontCaption).TextColor(p.Ink2).Grow(1)
			ui.Text(c, "⌄").FontSize(kit.FontCaption).TextColor(p.Ink3)
		})
	})
	if chip.Clicked() {
		*open = !*open
	}
	kit.ChipMenu(c, chip, open, func() {
		efforts := agentEfforts(model)

		for _, effort := range efforts {
			label := effortLabel(effort)
			if effort == "" {
				label = locales.TaskModelDefault()
			}
			if kit.AgentMenuItem(c, label, label, agentTierPaused(model, heyaapi.AgentPick{Agent: agent.ID, Account: account.ID, Model: model.ID}, effort)) {
				*open = false
				if seat == nil || snapshot.SeatSwitching != "" || effort == deref(seat.Effort) {
					return
				}
				ctx, name, current := a.context(), seat.Name, deref(seat.Model)
				a.run(func() { a.state.SetSeatModel(ctx, name, current, effort) })
			}
		}
	})
}

// agentUsageParts: usage comes from exact catalog picks and all matching seats
// of this account. Idle is deliberately empty. Counts use the backend's working
// value, once per seat.
func agentUsageParts(page *heyaapi.AgentsPage, snapshot appstate.Snapshot, base heyaapi.AgentPick, source *heyaapi.AISource) ([]string, int) {
	var parts []string
	matches := func(p heyaapi.AgentPick) bool {
		model := p.Model
		if page != nil {
			for _, tool := range page.Agents {
				if tool.ID == p.Agent {
					for _, account := range tool.Accounts {
						if account.ID == p.Account {
							model = agentRowModelID(account.Models, model)
						}
					}
				}
			}
		}
		return p.Agent == base.Agent && p.Account == base.Account && model == base.Model
	}
	if page != nil {
		if matches(page.Team.Main) {
			parts = append(parts, locales.AgentsUsageMain())
		}
		for _, lane := range []struct{ key, label string }{{"change", locales.AgentsUsageChange()}, {"check", locales.AgentsUsageCheck()}, {"research", locales.AgentsUsageResearch()}} {
			plan := page.Team.Hand[lane.key]
			used := plan.Primary.Pick != nil && matches(*plan.Primary.Pick)
			for _, pick := range plan.Backups {
				used = used || matches(pick)
			}
			if used {
				parts = append(parts, lane.label)
			}
		}
	}
	count := 0
	if source != nil && snapshot.SeatStatus != nil {
		seen := map[string]bool{}
		for _, listed := range source.Models {
			for _, seat := range snapshot.Seats {
				if seat.Name != listed.Seat || !matches(heyaapi.AgentPick{Agent: base.Agent, Account: base.Account, Model: deref(seat.Model)}) || seen[seat.Name] {
					continue
				}
				seen[seat.Name] = true
				for _, status := range snapshot.SeatStatus.Seats {
					if status.Name == seat.Name {
						count += status.Working
					}
				}
			}
		}
	}
	return parts, count
}

func agentBilling(cost string) string {
	switch cost {
	case "subscription":
		return locales.AgentsBillingSubscription()
	case "metered":
		return locales.AgentsBillingMetered()
	default:
		return aiCost(heyaapi.AIModel{Cost: &cost})
	}
}
