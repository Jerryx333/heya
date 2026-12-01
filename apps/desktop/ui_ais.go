package main

import (
	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"
	"slices"
	"strings"

	"github.com/egoist/mygo/ui"
)

// The old AI 来源 page is gone: the Agent page is the one place for
// accounts, models and dispatch. What is left here is what its rows still need.

func aiCost(model heyaapi.AIModel) string {
	if model.Cost != nil {
		if label := map[string]string{"free": locales.AisFree(), "subscription": locales.AisSubscription(), "credits": locales.AisCredits(), "metered": locales.AisMetered()}[*model.Cost]; label != "" {
			return label
		}
	}
	return locales.CommonUnverified()
}

func sourceModelForSeat(source *heyaapi.AISource, seat string) *heyaapi.AIModel {
	if source == nil {
		return nil
	}
	for i := range source.Models {
		if source.Models[i].Seat == seat {
			return &source.Models[i]
		}
	}
	return nil
}

// aiAccountMenu is an account card's ⋯ menu: rename, sign in again,
// delete. It is drawn only for an account paired with a credential name; a
// local or free account has no /api/accounts row to act on.
func (a *App) aiAccountMenu(c *ui.Context, account heyaapi.Account, busy, signing bool) {
	f := &a.accountForm
	label := locales.AgentsAccountMenu(accountName(account.Label))
	chip, open := a.agentCardMenu(c, "account:"+account.Name, label)
	kit.ChipMenu(c, chip, open, func() {
		if kit.AgentMenuItem(c, locales.AisRename(), locales.AisRenameSource(accountName(account.Label)), busy) {
			*open = false
			f.renaming, f.renameText = account.Name, account.Label
		}
		if account.Kind == "chatgpt" && !account.Local {
			if kit.AgentMenuItem(c, locales.AisSignInAgain(), locales.AisSignInSource(accountName(account.Label)), busy || signing) {
				*open = false
				a.confirmAccount(account, "login", locales.AisSignInAgain(), locales.AisSignInDetail(), locales.AisSignIn())
			}
		}
		inUse := busy || account.Main || len(account.Seats) > 0
		reason := ""
		if account.Main || len(account.Seats) > 0 {
			reason = locales.AisDeleteBlocked(accountUseLabels(account))
		}
		if reason != "" {
			ui.Text(c, reason).FontSize(kit.FontCaption).TextColor(kit.Colors(c.Theme().Dark).Ink3).MaxWidth(300).Padding(3, 9)
		}
		if kit.AgentMenuItemInk(c, locales.CommonDelete(), locales.AisDeleteSourceName(accountName(account.Label)), reason, kit.Colors(c.Theme().Dark).Danger, inUse) { // red, as every menu's 删除
			*open = false
			a.confirmAccount(account, "remove", locales.AisDeleteSource(), locales.AisDeleteDetail(), locales.CommonDelete())
		}
	})
}

// Translate reference keys supplied by the same server check that guards deletion.
func accountUseLabels(account heyaapi.Account) string {
	labels := accountUses(account, true)
	if len(labels) > 5 {
		return locales.AisUseSummary(strings.Join(labels[:5], " · "), len(labels))
	}
	return strings.Join(labels, " · ")
}

// accountUses are the places using the account, each said once: the main
// chat, lanes, rules counted, seats by name, and the tasks counted unless
// tasks is false (a subscription's details count them on their own).
func accountUses(account heyaapi.Account, tasks bool) []string {
	taskRefs, rules := map[string]bool{}, map[string]bool{}
	for _, ref := range account.Seats {
		if strings.HasPrefix(ref.Name, "task:") {
			taskRefs[ref.Name] = true
		}
		if strings.HasPrefix(ref.Name, "rule:") {
			rules[ref.Name] = true
		}
	}
	var labels []string
	add := func(label string) {
		if !slices.Contains(labels, label) {
			labels = append(labels, label)
		}
	}
	if account.Main {
		add(locales.AgentsUsageMain())
	}
	for _, ref := range account.Seats {
		label := kit.Fallback(ref.Label, ref.Name)
		switch ref.Name {
		case "main":
			label = locales.AgentsUsageMain()
		case "lane:change":
			label = locales.AgentsChange()
		case "lane:check":
			label = locales.AgentsCheck()
		case "lane:research":
			label = locales.AgentsResearch()
		default:
			if strings.HasPrefix(ref.Name, "task:") {
				if !tasks {
					continue
				}
				label = locales.AisUseTasks(len(taskRefs))
			}
			if strings.HasPrefix(ref.Name, "rule:") {
				label = locales.AisUseRules(len(rules))
			}
		}
		add(label)
	}
	return labels
}

// aiAccountRename is the card's account name being changed, under its top line.
func (a *App) aiAccountRename(c *ui.Context, account heyaapi.Account, busy bool) {
	f := &a.accountForm
	if f.renaming != account.Name {
		return
	}
	ui.Row(c).Gap(8).Children(func() {
		kit.FieldInput(c, &f.renameText, locales.AisSourceName()).Grow(1).Label(locales.AisSourceName()).Disabled(busy)
		if kit.PrimaryButton(c, locales.AisSaveName()).Disabled(busy || strings.TrimSpace(f.renameText) == "").Clicked() {
			ctx, name, label := a.context(), account.Name, strings.TrimSpace(f.renameText)
			f.renaming = ""
			a.run(func() { a.state.RenameAccount(ctx, name, label) })
		}
		if kit.OutlineButton(c, locales.CommonCancel()).Clicked() {
			f.renaming = ""
		}
	})
}

// aiAccountNotes explains terminal sign-in only after a definite signed-out read.
func (a *App) aiAccountNotes(c *ui.Context, account heyaapi.Account) {
	if account.SignedIn == nil || *account.SignedIn {
		return
	}
	if account.Local {
		kit.TeamText(c, locales.AisCodexLogin())
	} else if account.Kind == "claude" {
		kit.TeamText(c, locales.AisClaudeLogin())
	}
}

// seatOffNote is why a model menu greys a seat out, "" when it does not: switched off in the dispatch
// switch, or paused (the seat, its account or its model). 「已暂停」 is said only of a pause.
func seatOffNote(snapshot appstate.Snapshot, name string) string {
	if offSeats(snapshot.SeatStatus)[name] {
		return locales.TaskModelSeatOff()
	}
	if aiPaused(snapshot, name) {
		return locales.TaskModelPaused()
	}
	return ""
}

func aiPaused(snapshot appstate.Snapshot, name string) bool {
	if offSeats(snapshot.SeatStatus)[name] {
		return true
	}
	if snapshot.Team.AIs != nil {
		for _, source := range snapshot.Team.AIs.Sources {
			for _, model := range source.Models {
				if model.Seat == name {
					return source.Paused || model.Paused
				}
			}
		}
	}
	return false
}
