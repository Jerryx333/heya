package main

import (
	"fmt"
	"math"
	"strings"
	"time"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"

	"github.com/egoist/mygo/ui"
)

// Settings → AI → a subscription's details ( 第②b6步, 设计稿第 5 屏), one
// account only (more than one is 第③步): the 供应商 › name path back to the
// list with the same switch as its row and a ⋯ menu (重新登录 where the list
// offers it, 删除 last and red); the account's sign-in and quota; its models
// as the Agent page draws them; which Agent it can serve; and what is using it
// now. Everything comes from what Heya already reads: /app/ais, the Agent
// page and /api/accounts.

// openAISubscriptionDetail shows a subscription's details in place of the list.
func (a *App) openAISubscriptionDetail(id string) {
	a.aiDetail = aiProviderDetail{id: id, sub: true, request: new(int)}
}

// aiSubscriptionSourceByID is the subscription source with this id, nil when none.
func aiSubscriptionSourceByID(ais *heyaapi.AIs, id string) *heyaapi.AISource {
	if ais == nil {
		return nil
	}
	for i := range ais.Sources {
		if ais.Sources[i].ID == id && aiSubscriptionSource(ais.Sources[i]) {
			return &ais.Sources[i]
		}
	}
	return nil
}

// aiSubscriptionBody draws the open subscription's page; false when there is
// none to draw. Gone from /app/ais (deleted elsewhere), it closes.
func (a *App) aiSubscriptionBody(c *ui.Context, snapshot appstate.Snapshot) bool {
	source := aiSubscriptionSourceByID(snapshot.Team.AIs, a.aiDetail.id)
	if source == nil {
		if snapshot.Team.AIs != nil {
			a.closeAIDetail()
		}
		return false
	}
	agents, accounts := a.state.AgentsView(), a.state.AccountsView()
	var row *aiProviderRow
	for _, each := range a.aiProviderRows(snapshot, agents, accounts, a.state.ProvidersView()) {
		if each.kind == providerSubscription && each.id == source.ID {
			row = &each
			break
		}
	}
	if row == nil {
		return false
	}
	aiPageBody(c, func() { a.aiSubscriptionPage(c, snapshot, *source, *row, agents, accounts) })
	return true
}

// aiSubscriptionPage is the body: the path with the switch and ⋯, the
// account, the models, the Agents and what uses it.
func (a *App) aiSubscriptionPage(c *ui.Context, snapshot appstate.Snapshot, source heyaapi.AISource, row aiProviderRow, agents appstate.AgentsView, accounts appstate.AccountsView) {
	p := kit.Colors(c.Theme().Dark)
	d := &a.aiDetail
	agent, account := aiAgentAccount(agents.Page, source.ID)
	var old *heyaapi.Account
	if account != nil {
		old = oldAccountFor(accounts.List, account.Credential)
	}
	ui.Row(c).Gap(8).AlignItems(ui.Center).FillWidth().Children(func() {
		if kit.AccentTextButton(c, locales.AiSegProviders()).FontSize(kit.FontBody).Label(locales.AiDetailBack()).Clicked() {
			a.closeAIDetail()
		}
		ui.Text(c, "›").TextColor(p.Ink3)
		aiProviderMark(c, row.name, row.off)
		ui.Text(c, row.name).FontSize(kit.FontEmphasis).Bold().TextColor(p.InkStrong).SingleLine().Shrink(1)
		kit.Tag(c, aiBillingLabel(row))
		ui.Box(c).Grow(1)
		if d.deleting {
			a.spinner(c)
			ui.Text(c, locales.AiDetailDeleting()).FontSize(kit.FontBody).TextColor(p.Ink2)
		}
		on := !row.off
		sw := ui.Switch(c, &on).Label(locales.AiProvidersToggle(row.name)).Disabled(row.toggle == nil || row.busy || d.deleting)
		if row.toggle != nil {
			toggle := row.toggle
			sw.OnChange(func() { toggle(on) })
		}
		a.aiSubscriptionMenu(c, row, old, accounts)
	})
	// Off, or a switch that cannot be used: the same words as the list's row.
	switch {
	case row.locked != "":
		ui.Text(c, row.locked).FontSize(kit.FontBody).TextColor(p.Ink3).LineHeight(1.4).Pretty()
	case row.off:
		ui.Text(c, locales.AiProvidersOff()).FontSize(kit.FontBody).TextColor(p.Ink3).LineHeight(1.4).Pretty()
	}
	for _, err := range []string{agents.Error, accounts.Error} {
		if err != "" {
			kit.ErrorRow(c, err)
		}
	}
	a.aiSubscriptionAccount(c, source, row)
	a.aiSubscriptionModels(c, snapshot, source, agents, agent, account)
	a.aiSubscriptionAgents(c, source, row, agent)
	aiSubscriptionUses(c, old)
}

// aiSubscriptionMenu is the ⋯ menu: 重新登录 where the list's row offers it,
// then 删除 last and red, grey with why while something uses the account.
func (a *App) aiSubscriptionMenu(c *ui.Context, row aiProviderRow, old *heyaapi.Account, accounts appstate.AccountsView) {
	p := kit.Colors(c.Theme().Dark)
	d := &a.aiDetail
	chip, open := a.agentCardMenu(c, "subscription:"+row.id, locales.AiDetailMenu(row.name))
	kit.ChipMenu(c, chip, open, func() {
		if row.relogin != nil && kit.AgentMenuItem(c, locales.AisSignInAgain(), locales.AisSignInSource(row.name), row.busy || d.deleting) {
			*open = false
			row.relogin()
		}
		reason := ""
		switch {
		case old == nil:
			reason = locales.AiSubNoDelete()
		case old.Main || len(old.Seats) > 0:
			reason = locales.AisDeleteBlocked(accountUseLabels(*old))
		}
		if reason != "" {
			ui.Text(c, reason).FontSize(kit.FontCaption).TextColor(p.Ink3).MaxWidth(300).Padding(3, 9)
		}
		off := reason != "" || d.confirmingDelete || d.deleting || accounts.Working != ""
		if kit.AgentMenuItemInk(c, locales.AiSubDelete(), locales.AiDetailDeleteLabel(row.name), reason, p.Danger, off) && !off {
			*open = false
			a.deleteSubscription(*old)
		}
	})
}

// deleteSubscription asks first and removes the account as the Agent page's
// 删除 does; done, back to the list (read again by the change itself).
func (a *App) deleteSubscription(account heyaapi.Account) {
	d := &a.aiDetail
	d.confirmingDelete = true
	request, ctx := d.request, a.context()
	a.run(func() {
		done := false
		if a.confirm(locales.AisDeleteSource(), locales.AisDeleteDetail(), "", locales.CommonDelete()) {
			a.showAIDeleting(request)
			a.state.AccountAction(ctx, account.Name, "remove")
			done = a.state.AccountsView().Error == ""
		}
		a.uiUpdate(func() {
			d := &a.aiDetail
			if d.request != request {
				return
			}
			d.confirmingDelete, d.deleting = false, false
			if done {
				a.closeAIDetail()
			}
		})
		a.stateChanged()
	})
}

// aiSubscriptionAccount is the account's card: how its sign-in is (the list's
// words) and its quota windows, week first; none read says so.
func (a *App) aiSubscriptionAccount(c *ui.Context, source heyaapi.AISource, row aiProviderRow) {
	p := kit.Colors(c.Theme().Dark)
	ui.Column(c).FillWidth().Gap(8).Margin(8, 0, 0, 0).Children(func() {
		aiDetailHeading(c, locales.AiSubAccount(), "")
		ui.Column(c).FillWidth().Gap(12).Padding(12, 16).Radius(kit.RadiusBox).Border(1, p.Line).Background(p.Card).Children(func() {
			switch {
			case row.problem != "":
				ui.Row(c).Gap(8).AlignItems(ui.Center).FillWidth().Children(func() {
					ui.Box(c).Size(6, 6).Radius(3).Shrink(0).Background(p.Danger)
					ui.Text(c, row.problem).FontSize(kit.FontBody).TextColor(p.Danger).LineHeight(1.4).Pretty().Shrink(1)
					if row.relogin != nil && kit.CompactOutlineButton(c, locales.AisSignInAgain()).Label(locales.AisSignInSource(row.name)).TextColor(p.Accent).Disabled(row.busy).Clicked() && !row.busy {
						row.relogin()
					}
				})
			case row.signedIn:
				ui.Row(c).Gap(8).AlignItems(ui.Center).Children(func() {
					ui.Box(c).Size(6, 6).Radius(3).Shrink(0).Background(p.Online)
					ui.Text(c, locales.AiProvidersSignedIn()).FontSize(kit.FontBody).TextColor(p.Ink)
				})
			}
			windows := aiSubscriptionWindows(source.Quota)
			if len(windows) == 0 {
				ui.Text(c, locales.AiSubNoQuota()).FontSize(kit.FontBody).TextColor(p.Ink3)
				return
			}
			for _, quota := range windows {
				a.aiSubscriptionQuota(c, quota)
			}
		})
	})
}

// aiSubscriptionWindows are the week window, then the 5-hour one, when heya has them.
func aiSubscriptionWindows(quota []heyaapi.QuotaWindow) []heyaapi.QuotaWindow {
	var out []heyaapi.QuotaWindow
	for _, window := range []string{"week", "5h"} {
		for _, each := range quota {
			if each.Window == window {
				out = append(out, each)
				break
			}
		}
	}
	return out
}

// aiSubscriptionQuota is one window: 本周已用 N% and when it resets (this
// Mac's time zone), a thin bar across the card under them.
func (a *App) aiSubscriptionQuota(c *ui.Context, quota heyaapi.QuotaWindow) {
	p := kit.Colors(c.Theme().Dark)
	percent := fmt.Sprintf("%.0f", quota.Used)
	text := locales.AgentsWeekUsed(percent)
	if quota.Window == "5h" {
		text = locales.AgentsFiveHoursUsed(percent)
	}
	used := float32(math.Max(0, math.Min(100, quota.Used)) / 100)
	ui.Column(c).FillWidth().Gap(4).Children(func() {
		ui.Row(c).FillWidth().Gap(8).AlignItems(ui.Center).Children(func() {
			ui.Text(c, text).FontSize(kit.FontBody).TextColor(p.Ink).Grow(1)
			if quota.ResetsAt != nil && time.UnixMilli(*quota.ResetsAt).After(a.now()) {
				ui.Text(c, quotaResetLabel(*quota.ResetsAt)).FontSize(kit.FontCaption).TextColor(p.Ink3)
			}
		})
		ui.Row(c).FillWidth().Height(4).Radius(2).Background(p.Card2).Children(func() {
			if used > 0 {
				ui.Box(c).Grow(used).Basis(0).Height(4).Radius(2).Background(p.Accent)
			}
			if used < 1 {
				ui.Box(c).Grow(1 - used).Basis(0).Height(4)
			}
		})
	})
}

// aiSubscriptionModels is the models: the Agent page's rows (default effort,
// in use, switch and ⋯ as there); without the Agent page's account, the
// /app/ais models read only.
func (a *App) aiSubscriptionModels(c *ui.Context, snapshot appstate.Snapshot, source heyaapi.AISource, view appstate.AgentsView, agent *heyaapi.AgentRow, account *heyaapi.AgentAccount) {
	p := kit.Colors(c.Theme().Dark)
	ui.Column(c).FillWidth().Gap(8).Margin(8, 0, 0, 0).Children(func() {
		aiDetailHeading(c, locales.AiDetailModels(), locales.AiSubModelsNote())
		if account != nil && len(account.Models) > 0 {
			ui.Column(c).FillWidth().Padding(4, 16).Radius(kit.RadiusBox).Border(1, p.Line).Background(p.Card).Children(func() {
				agentModelColumns(c)
				enabled := agent.On && account.On
				for _, model := range agentVisibleModels(account.Models) {
					kit.NavRule(c)
					a.agentModelRow(c, view, snapshot, *agent, *account, model, &source, enabled)
				}
			})
			return
		}
		if len(source.Models) == 0 {
			ui.Text(c, locales.AiSubNoModels()).FontSize(kit.FontBody).TextColor(p.Ink2)
			return
		}
		kit.NavGroup(c, func() {
			for i, model := range source.Models {
				if i > 0 {
					kit.NavRule(c)
				}
				ui.Row(c).FillWidth().Gap(12).Padding(8, 16).AlignItems(ui.Center).Children(func() {
					ink, state := p.Ink, locales.AiSubModelOn()
					if source.Paused || model.Paused {
						ink, state = p.Ink3, locales.AisPaused()
					}
					ui.Text(c, model.Label).FontSize(kit.FontBody).TextColor(ink).SingleLine().Grow(1).Shrink(1)
					ui.Text(c, state).FontSize(kit.FontBody).TextColor(p.Ink2)
				})
			}
		})
	})
}

// aiSubscriptionAgents is 能在哪些 Agent 里用, said rather than switched: a
// subscription is its own Agent's sign-in and serves that Agent only, so the
// one switch there could be is the one at the top right (启用) — no second
// one here. Its own Agent says whether it is on; the others are grey and say
// why not.
func (a *App) aiSubscriptionAgents(c *ui.Context, source heyaapi.AISource, row aiProviderRow, agent *heyaapi.AgentRow) {
	p := kit.Colors(c.Theme().Dark)
	tool, _, _ := strings.Cut(source.ID, "/")
	own := aiServedAgent(tool)
	ownName := aiAgentName(own)
	if agent != nil && agent.Label != "" {
		ownName = agent.Label
	}
	listed := append([]string(nil), aiAgentsListed...)
	found := false
	for _, each := range listed {
		found = found || each == own
	}
	if !found {
		listed = append([]string{own}, listed...)
	}
	ui.Column(c).FillWidth().Gap(8).Margin(8, 0, 0, 0).Children(func() {
		aiDetailHeading(c, locales.AiDetailAgents(), locales.AiSubAgentsNote())
		kit.NavGroup(c, func() {
			for i, each := range listed {
				if i > 0 {
					kit.NavRule(c)
				}
				name, ink := aiAgentName(each), p.Ink3
				if each == own {
					name, ink = ownName, p.InkStrong
				}
				ui.Row(c).FillWidth().Gap(12).Padding(12, 16).AlignItems(ui.Center).Children(func() {
					ui.Text(c, name).FontSize(kit.FontBody).Bold().TextColor(ink).Grow(1).Shrink(1)
					switch {
					case each != own:
						ui.Text(c, locales.AiSubAgentOnly(ownName)).FontSize(kit.FontBody).TextColor(p.Ink3)
					case row.off:
						ui.Text(c, locales.AiSubAgentOff()).FontSize(kit.FontBody).TextColor(p.Ink3)
					default:
						ui.Row(c).Gap(6).AlignItems(ui.Center).Children(func() {
							ui.Box(c).Size(6, 6).Radius(3).Shrink(0).Background(p.Online)
							ui.Text(c, locales.AiSubAgentOn()).FontSize(kit.FontBody).TextColor(p.Ink)
						})
					}
				})
			}
		})
	})
}

// aiSubscriptionUses is 正在用这个订阅: how many tasks going on use the account
// (its task:<id> uses, each task once, as the Agent page counts them), then
// the main chat and seats using it.
func aiSubscriptionUses(c *ui.Context, old *heyaapi.Account) {
	p := kit.Colors(c.Theme().Dark)
	tasks := map[string]bool{}
	var uses []string
	if old != nil {
		for _, seat := range old.Seats {
			if strings.HasPrefix(seat.Name, "task:") {
				tasks[seat.Name] = true
			}
		}
		uses = accountUses(*old, false)
	}
	ui.Column(c).FillWidth().Gap(8).Margin(8, 0, 0, 0).Children(func() {
		aiDetailHeading(c, locales.AiSubUsesTitle(), "")
		kit.NavGroup(c, func() {
			ui.Row(c).FillWidth().Gap(8).Padding(12, 16).AlignItems(ui.Center).Children(func() {
				if len(tasks) == 0 {
					ui.Text(c, locales.AiSubNoTasks()).FontSize(kit.FontBody).TextColor(p.Ink2)
					return
				}
				ui.Box(c).Size(6, 6).Radius(3).Shrink(0).Background(p.Online)
				ui.Text(c, locales.AgentsTasksInUse(len(tasks))).FontSize(kit.FontBody).TextColor(p.InkStrong)
			})
			for _, use := range uses {
				kit.NavRule(c)
				ui.Row(c).FillWidth().Gap(12).Padding(8, 16).AlignItems(ui.Center).Children(func() {
					ui.Text(c, use).FontSize(kit.FontBody).TextColor(p.Ink).Grow(1).Shrink(1)
					ui.Text(c, locales.AiDetailInUse()).FontSize(kit.FontBody).TextColor(p.Ink3)
				})
			}
		})
	})
}

// aiServedAgent is the Agent page's tool id as the providers' Agents are
// named: heya's claude-code is claude, claude-api the direct one.
func aiServedAgent(tool string) string {
	switch tool {
	case "claude-code":
		return "claude"
	case "claude-api":
		return "native-api"
	}
	return tool
}
