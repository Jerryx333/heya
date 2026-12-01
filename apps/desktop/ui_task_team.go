package main

import (
	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"
	"slices"

	"github.com/egoist/mygo/ui"
)

// The seats a task was given and why are not shown on its page (// 「这里展示这个没啥用」), nor its paused ones:
// the model chip already marks a paused lead.
func (a *App) taskTeam(c *ui.Context, task heyaapi.Task, snapshot appstate.Snapshot) {
	if task.RuleOffer == nil {
		delete(a.taskRuleOffers, task.ID)
	}
	if offer := task.RuleOffer; offer != nil && a.taskRuleOffers[task.ID] != *offer {
		ui.Row(c).Gap(8).AlignItems(ui.Center).Children(func() {
			kit.TeamText(c, ruleOfferQuestion(*offer))
			for _, action := range []struct{ label, path string }{{locales.TaskTeamOK(), "accept"}, {locales.TaskTeamNone(), "dismiss"}} {
				button := kit.OutlineButton(c, action.label)
				if action.path == "accept" {
					button.BorderColor(kit.Colors(c.Theme().Dark).Accent)
				}
				if button.Disabled(snapshot.Team.Busy || action.path == "accept" && snapshot.Team.Policy == nil).Clicked() {
					a.answerRuleOffer(task.ID, *offer, action.path, snapshot.Team)
				}
			}
		})
		if snapshot.Team.Error != "" {
			kit.ErrorRow(c, snapshot.Team.Error)
		}
	}
}

// taskModelChip says what the task runs on and switches it (「任务
// 需要支持切换模型」「mac 也要改」), as New task's Agent chip: maker → model →
// tier, over the seats that can lead it,
// a Claude Code or Codex one with all its models, another with its own. The
// turn under way finishes on the old one; another kind of model starts a new
// session, which heya tells what the task is. A task with no seat, or no seats
// to offer, shows it as words, red when Opus's safeguards put it in.
func (a *App) taskModelChip(c *ui.Context, task heyaapi.Task, seats []heyaapi.Seat, snapshot appstate.Snapshot) {
	// Another computer runs it exactly: its model is a Selection, not one of the seats here.
	if task.Selection != nil && deref(task.Seat) == "" {
		a.taskSelectionChip(c, task)
		return
	}
	name := taskModelName(task, seats)
	if slices.Contains(task.PausedAIs, deref(task.Seat)) || aiPaused(snapshot, deref(task.Seat)) {
		name = locales.TaskTeamPausedName(name)
	}
	lead, current := leadSeats(seats), deref(task.Seat)
	// The backend prefers CLI for new tasks; include an existing direct task's row.
	for _, seat := range seats {
		if seat.Adapter == "native-api" && (seat.Name == current || pickKeyAccount(seat.Name) == pickKeyAccount(current)) && !slices.ContainsFunc(lead, func(s heyaapi.Seat) bool { return s.Name == seat.Name }) {
			lead = append(lead, seat)
		}
	}
	off := offSeats(snapshot.SeatStatus)
	if current == "" || len(lead) == 0 || (task.Status != "running" && task.Status != "idle") {
		if actual := task.Actual; actual != nil && actual.Switched != nil {
			tintedChip(c, nil, name, false, kit.Colors(c.Theme().Dark).Danger)
		} else {
			fixedChip(c, nil, name, false)
		}
		return
	}
	if task.Locked != nil {
		a.loadLockOptions()
		lead = lockedLead(lead, *task.Locked, a.lock.options, current)
	}
	effort := deref(task.Effort)
	// Stopped for a used-up quota: not another sign-in of the same provider; the daemon says which.
	sameProvider := func(seat string) bool { return slices.Contains(task.StopBlocked, seat) }
	blocked := func(seat string) bool {
		return off[seat] || aiPaused(snapshot, seat) || slices.Contains(task.PausedAIs, seat) || sameProvider(seat)
	}
	// The seat it is on, from all of them: a task keeps the full name of its
	// model and tier, which under an Agent catalog is seldom the one row per
	// account the menu offers (codex-sol 评审): that account's row
	// stands for it.
	on, row := deref(task.Model), current
	for _, item := range seats {
		if item.Name == current && on == "" {
			on = deref(item.Model)
		}
	}
	row = taskMenuRow(lead, current, deref(task.LeadPick))
	models := func(seat heyaapi.Seat) []heyaapi.ModelOption {
		if !seat.Local && (seat.Adapter == "claude" || seat.Adapter == "codex") {
			return taskModelOptions(snapshot, seat)
		}
		return nil
	}
	choices := a.seatChoices(lead, models, func(seat string) string {
		if off[seat] {
			return locales.TaskModelSeatOff()
		}
		if sameProvider(seat) {
			return locales.TaskModelSameProvider()
		}
		if blocked(seat) {
			return locales.TaskModelPaused()
		}
		return ""
	})
	// A seat billed by use is offered, marked 按量, and asked about first.
	for i := range choices {
		if meteredSeat(seats, choices[i].account) {
			choices[i].mark = locales.AisMetered()
		}
	}
	// The tools Settings lists that only take handed jobs, greyed with why.
	choices = append(choices, a.handedOnlyChoices(c, choices)...)
	// A task's model is changed by Agent · provider, its models under each
	// ( 确定; New task keeps one row a model, by maker).
	for i := range choices {
		for _, seat := range lead {
			if seat.Name == choices[i].account {
				label := seatGroupLabel(seat)
				choices[i].section, choices[i].sectionLabel, choices[i].via = "via:"+label, label, ""
				choices[i].reads = a.tableReads(choices[i].model)
			}
		}
	}
	menu := pickMenu{
		prefs: a.modelPrefs, manage: a.openSettings,
		choices: choices,
		at:      pickAt{row, on, effort},
		pick: func(at pickAt, done bool) {
			a.taskModelMenu = !done
			to := at.account
			if to == row {
				to = current
			}
			if blocked(to) || (to == current && at.tier == effort && (at.model == "" || at.model == on)) {
				return
			}
			// A tier alone names no model: the task keeps its own.
			model := at.model
			if to == current && model == on {
				model = ""
			}
			ctx, id := a.context(), task.ID
			metered, label := meteredSeat(seats, to), at.model
			for _, choice := range choices {
				if choice.account == at.account && choice.model == at.model {
					label = choice.name
				}
			}
			a.run(func() {
				// The yes is this task's and this switch's only: another task, a subtask or a move asks again.
				if metered && !a.confirm(locales.TaskMeteredTitle(), locales.TaskTeamMeteredConfirm(label), "", locales.CommonContinue()) {
					return
				}
				// Said before it happens (需求屏 10,  ⑦): a switch that cannot carry on the conversation starts a new one
				// after this turn, handed this turn's results. One that carries on, or a daemon that cannot tell, just switches.
				if resume, known := a.state.PreviewTaskSeat(ctx, id, to, at.tier, model); known && !resume &&
					!a.confirm(locales.TaskSwitchNewTitle(), locales.TaskSwitchNewBody(label), "", locales.TaskSwitchNewGo()) {
					return
				}
				if err := a.state.SwitchTaskSeat(ctx, id, to, at.tier, model, metered); err == nil {
					a.state.RefreshTeam(ctx)
					a.stateChanged()
				}
			})
		},
	}
	menuChip(c, nil, name, &a.taskModelMenu, locales.TaskTeamSwitch(), func() {
		pickSteps(c, &a.taskBrowse, menu)
	})
	if !a.taskModelMenu {
		a.taskBrowse.open = false
	}
}

// meteredSeat says whether a seat (by its name, or the full name an alias row stands for) is on an account billed
// by use. An older server says no billing: nothing is marked or asked, as before.
func meteredSeat(seats []heyaapi.Seat, name string) bool {
	for _, seat := range seats {
		if seat.Name == name || seat.Pick != "" && seat.Pick == name {
			return seat.Billing == "metered"
		}
	}
	return false
}

// lockedLead keeps a locked task's seats to its makers', as the
// iPhone's switchSeats: until heya says which those are, only the seat it is on,
// whose models and tiers it may still change.
func lockedLead(lead []heyaapi.Seat, lock heyaapi.TaskLock, options *heyaapi.TaskLockOptions, current string) []heyaapi.Seat {
	allowed := map[string]bool{current: true}
	if options != nil {
		for _, choice := range options.Makers {
			if slices.Contains(lock.Makers, choice.Maker) {
				for _, name := range choice.Lead {
					allowed[name] = true
				}
			}
		}
	}
	var kept []heyaapi.Seat
	for _, seat := range lead {
		if allowed[seat.Name] {
			kept = append(kept, seat)
		}
	}
	return kept
}

// The server owns offers; remember a successful answer while its task refresh arrives.
func (a *App) answerRuleOffer(id int64, offer heyaapi.RuleOffer, action string, view appstate.TeamView) {
	body := map[string]any{"taskId": id}
	if action == "accept" {
		var revision *int
		if view.Policy != nil {
			for _, rule := range view.Policy.Rules {
				if rule.Kind == offer.Kind && rule.Lane == offer.Lane {
					r := rule.Revision
					revision = &r
				}
			}
		}
		body["expectedRevision"] = revision
	}
	ctx := a.context()
	a.run(func() {
		if a.state.ChangeTeam(ctx, "POST", "/app/team/offers/"+action, body) {
			a.uiUpdate(func() {
				if a.taskRuleOffers == nil {
					a.taskRuleOffers = map[int64]heyaapi.RuleOffer{}
				}
				a.taskRuleOffers[id] = offer
			})
		}
		a.state.RefreshTask(ctx, id)
		a.state.RefreshTasks(ctx)
		a.stateChanged()
	})
}

// ruleOfferQuestion names the lane the rule changes: a 「好」 changes who does
// that step of this kind of work, not the task's lead.
func ruleOfferQuestion(offer heyaapi.RuleOffer) string {
	step := map[string]string{"write": locales.TaskTeamWrite(), "review": locales.TaskTeamReview(), "draft": locales.TaskTeamDraft()}[offer.Lane]
	if step == "" {
		step = locales.TaskTeamWork()
	}
	return locales.TaskTeamOffer(offer.Kind, step, offer.Label)
}

// taskMenuRow is the menu row a task's seat stands on: the seat when it is a row, else its account's row,
// found from the seat's own pick or, for an alias ('claude-opus'), the full pick it stands for (leadPick);
// the row itself may be an alias too, matched by its Pick (老板  第二次截图).
// Without one the menu opens on nothing.
func taskMenuRow(lead []heyaapi.Seat, current, leadPick string) string {
	if slices.ContainsFunc(lead, func(s heyaapi.Seat) bool { return s.Name == current }) {
		return current
	}
	for _, key := range []string{current, leadPick} {
		if account := pickKeyAccount(key); key != "" && account != key {
			for _, item := range lead {
				// A row may itself be an alias (the main chat's 'claude-opus'): its own full name says its account.
				if pickKeyAccount(item.Name) == account || item.Pick != "" && pickKeyAccount(item.Pick) == account {
					return item.Name
				}
			}
		}
	}
	return current
}
