package main

import (
	"regexp"
	"strings"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"
)

// New task's Agent chip picks in three steps (ui_pick_steps.go). The
// pick stays the default for the next task unless 仅此一次 is ticked: then the
// next one is back on the last kept.

// seatChoices are the models the seats offer, one choice per seat and model:
// models lists a seat's, none being the seat's own as it is.
// off says why a seat cannot be picked, "" when it can: locales.TaskModelPaused() or another reason.
func (a *App) seatChoices(seats []heyaapi.Seat, models func(heyaapi.Seat) []heyaapi.ModelOption, off func(string) string) []pickChoice {
	var choices []pickChoice
	for _, seat := range seats {
		options, note := models(seat), off(seat.Name)
		if len(options) == 0 {
			options = []heyaapi.ModelOption{{ID: deref(seat.Model), Label: seatModelLabel(seat)}}
		}
		for _, option := range options {
			maker := a.modelMaker(seat, option.ID)
			name := modelName(&option.ID, option.Label)
			if option.ID == "" {
				name = seatModelLabel(seat)
			}
			match := claudeModel.FindStringSubmatch(strings.ToLower(option.ID))
			tier := deref(option.DefaultEffort)
			for _, t := range option.Efforts {
				if t == deref(seat.Effort) {
					tier = t
				}
			}
			choices = append(choices, pickChoice{identity: seat.Identity, native: seat.Adapter == "native-api", account: seat.Name, accountLabel: accountLabel(seat), maker: maker, makerLabel: a.makerLabel(maker),
				model: option.ID, name: name, latest: match != nil && match[2] == "", tiers: option.Efforts, defaultTier: tier, off: note != "", offNote: note,
				via: accountLabel(seat)})
		}
	}
	return choices
}

// modelMaker is who serves a model on a seat: for the seat's own, heya's word
// for it (the lock options); for another, or before those have come, what its
// name tells; else the seat's (an account may offer several makers', codex-sol
// 评审).
func (a *App) modelMaker(seat heyaapi.Seat, model string) string {
	if model == "" || model == deref(seat.Model) {
		if maker, _ := a.seatMaker(seat.Name); maker != "" {
			return maker
		}
	}
	if maker := guessMaker(model, ""); maker != "" {
		return maker
	}
	if maker, _ := a.seatMaker(seat.Name); maker != "" {
		return maker
	}
	return guessMaker(deref(seat.Model), seat.Adapter)
}

// seatGroupLabel is a seat's tool and account, as its label says them
// ("Claude Code · Claude 订阅 · Fable 5.2" → Claude Code · Claude 订阅): the
// heading a task's model menu groups its models under.
func seatGroupLabel(seat heyaapi.Seat) string {
	label := seatLabel(seat)
	parts := strings.Split(label, " · ")
	switch {
	case len(parts) >= 3:
		return strings.Join(parts[:len(parts)-1], " · ")
	case len(parts) == 2:
		// The catalog names a seat by heya's pickLabel (src/agents/pick-label.ts),
		// which ends on the model and says no part twice: two parts are the tool
		// and the model, a provider named as its tool said once (「Qwen Code ·
		// Qwen4 Max 预览」 over qmodel_latest). Older seat tables
		// are upgraded by the daemon and older backends refused.
		return parts[0]
	case seat.Adapter == "claude" || seat.Adapter == "codex":
		return agentName(seat.Adapter) // a name alone says nothing of the tool
	}
	return label
}

// accountLabel is a seat's account as its label says it: the words between
// the tool and the model ("Claude Code · Claude 订阅 · Fable 5.2" → Claude 订阅).
func accountLabel(seat heyaapi.Seat) string {
	parts := strings.Split(seatLabel(seat), " · ")
	if len(parts) >= 3 {
		return strings.Join(parts[1:len(parts)-1], " · ")
	}
	return parts[0]
}

// pickKeyAccount is the account part of an Agent catalog pick's name
// ("claude-code/claude:opus@high" → claude-code/claude), else the name.
func pickKeyAccount(name string) string {
	if m := pickKeyName.FindStringSubmatch(name); m != nil {
		return m[1]
	}
	return name
}

var pickKeyName = regexp.MustCompile(`^([a-z0-9][a-z0-9-]*/[a-z0-9][a-z0-9-]*):`)

// pickName is what a seat runs, as the chip says it: "Opus 5.5 · high".
func pickName(snapshot appstate.Snapshot, seat heyaapi.Seat, model, effort string) string {
	if model == "" {
		return modelEffort(nil, &effort, seatModelLabel(seat))
	}
	name := model
	for _, option := range taskModelOptions(snapshot, seat) {
		if option.ID == model {
			name = option.Label
		}
	}
	return modelEffort(&model, &effort, name)
}

// seatChip is the one Agent chip: it says what the task runs on, and
// its menu has that same pick lit at each step.
func (a *App) seatChip(c *ui.Context, snapshot appstate.Snapshot, _ []heyaapi.Seat) {
	if a.taskOptions != nil {
		a.exactModelChip(c, snapshot)
		return
	}
	chosen := a.taskSeat(snapshot)
	seat, model, effort, picked := a.taskModel(snapshot)
	if !picked {
		model, effort = deref(seat.Model), deref(seat.Effort)
	}
	agent := locales.TaskModelDefault()
	if chosen != "" || picked {
		agent = pickName(snapshot, seat, model, effort)
	}
	if a.seatOnce {
		agent = locales.TaskPickerOnceChip(agent)
	}
	// Default is the Main chat's seat (heya leads a task that names none from
	// it), unless that seat cannot lead or is off.
	main, mainName := locales.TaskModelNoAI(), ""
	if m := snapshot.MainSeat; m != nil && !aiPaused(snapshot, m.Seat) {
		mainName = m.Seat
		for _, s := range leadSeats(snapshot.Seats) {
			if s.Name == m.Seat {
				main = pickName(snapshot, s, deref(s.Model), deref(s.Effort))
			}
		}
	}
	paused := func(name string) string { return seatOffNote(snapshot, name) }
	menu := pickMenu{
		prefs: a.modelPrefs, manage: a.openSettings,
		choices: a.awayOff(snapshot, a.seatChoices(leadSeats(snapshot.Seats), func(s heyaapi.Seat) []heyaapi.ModelOption { return taskModelOptions(snapshot, s) }, paused)),
		at:      pickAt{seat.Name, model, effort},
		prefer:  []string{mainName},
		pick: func(at pickAt, done bool) {
			a.setSeat(at.account)
			a.newModel = taskModelPick{}
			if at.model != "" {
				a.newModel = taskModelPick{at.account, at.model, at.tier}
			}
			a.seatMenu = !done
		},
	}
	menuField(c, kit.IconSpark, locales.TasksOptionWho(), agent, false, &a.seatMenu, locales.TaskModelWho(), func() {
		if menuItem(c, locales.TaskModelDefault(), main, false, chosen == "" && !picked) {
			a.setSeat("")
			a.newModel = taskModelPick{}
		}
		menuRule(c)
		pickSteps(c, &a.browse, menu)
		menuRule(c)
		once := locales.TaskPickerOnce()
		if a.seatOnce {
			once = "✓ " + once // l10n:content 勾选记号
		}
		if menuItem(c, once, locales.TaskPickerOnceNote(), false, a.seatOnce) {
			a.seatOnce = !a.seatOnce
		}
	})
	if !a.seatMenu {
		a.browse.open = false
	}
}

// awayOff greys out, with another computer picked, the models only this Mac
// can run:
// heya would refuse the start (machine-account) only after 发送.
func (a *App) awayOff(snapshot appstate.Snapshot, choices []pickChoice) []pickChoice {
	if !awayPick(a.taskComputer()) {
		return choices
	}
	here := map[string]bool{}
	for _, seat := range snapshot.Seats {
		here[seat.Name] = seat.HereOnly
	}
	for i, choice := range choices {
		if here[choice.account] && !choice.off {
			choices[i].off, choices[i].offNote = true, locales.TaskModelHereOnly(a.hostName())
		}
	}
	return choices
}

// awayPick: the computer picked is another Mac, not Auto nor this one.
func awayPick(pick string) bool { return pick != "" && pick != "local" }

// requestSeat is the seat New task names (submitTask): the model picked's,
// for Default the Main chat's; none for Default with no model picked, which
// another Mac runs on its own.
func (a *App) requestSeat(snapshot appstate.Snapshot) string {
	if seat, _, _, ok := a.taskModel(snapshot); ok {
		return seat.Name
	}
	return a.taskSeat(snapshot)
}

// seatHereOnly: the seat New task names runs only on this Mac.
func (a *App) seatHereOnly(snapshot appstate.Snapshot) bool {
	name := a.requestSeat(snapshot)
	for _, seat := range snapshot.Seats {
		if seat.Name == name && name != "" {
			return seat.HereOnly
		}
	}
	return false
}
