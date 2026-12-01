package main

import (
	"net/url"
	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/egoist/mygo/ui"
)

func (a *App) refreshTaskOptions(c *ui.Context) {
	q := url.Values{}
	if len(a.attachFor(&a.newDraft).items) > 0 {
		q.Set("attachments", "true")
	}
	if a.newDir != "" {
		q.Set("cwd", a.newDir)
	}
	// Attachments and locks are also rechecked by POST; include the current draft for both menus.
	if a.lock.on {
		q.Set("privateWork", "true")
		if maker := a.exactMaker(); maker != "" {
			q.Add("lockMaker", maker)
		}
	}
	key := q.Encode()
	if !a.taskOptionsLoading && (a.taskOptionsAt.IsZero() || a.now().Sub(a.taskOptionsAt) > 15*time.Second || key != a.taskOptionsQuery) {
		a.taskOptionsLoading = true
		a.taskOptionsAt = a.now()
		a.taskOptionsQuery = key
		ctx := a.context()
		a.run(func() {
			options, err := a.state.TaskOptions(ctx, q)
			a.uiUpdate(func() {
				a.taskOptionsLoading = false
				if key != a.taskOptionsQuery {
					return
				}
				a.applyTaskOptions(options, err)
			})
			a.stateChanged()
		})
	}
	c.After(15 * time.Second)
}

// No models (no model directory: heyaapi turns its 404 into that) brings back the old seat menu.
// Any other failure is passing (offline, a timeout): the last table stays, so the menus do not flip back and forth.
func (a *App) applyTaskOptions(options heyaapi.TaskOptions, err error) {
	switch {
	case err != nil:
	case len(options.Models) > 0:
		a.taskOptions = &options
	default:
		a.taskOptions = nil
	}
}
func (a *App) exactPick(snapshot appstate.Snapshot) (string, string) {
	if a.taskOptions == nil {
		return "", ""
	}
	choice, tier := a.newModel.seat, a.newModel.effort
	for _, m := range a.taskOptions.Models {
		if strings.EqualFold(m.Choice, choice) {
			valid := false
			for _, e := range m.Efforts {
				if deref(e) == tier {
					valid = true
				}
			}
			if !valid && len(m.Efforts) > 0 {
				tier = deref(m.Efforts[0])
			}
			return m.Choice, tier
		}
	}
	// Translate the remembered legacy preference once, without exposing its account in the menu.
	seat, model, effort, ok := a.taskModel(snapshot)
	if !ok {
		model, effort = deref(seat.Model), deref(seat.Effort)
	}
	for _, m := range a.taskOptions.Models {
		if strings.EqualFold(m.Selection.ID, model) {
			return m.Choice, effort
		}
	}
	if len(a.taskOptions.Models) > 0 {
		m := a.taskOptions.Models[0]
		tier = ""
		if len(m.Efforts) > 0 {
			tier = deref(m.Efforts[0])
		}
		return m.Choice, tier
	}
	return "", ""
}
func taskCellNote(cell heyaapi.TaskCell) string {
	if cell.State == "metered-consent" {
		return locales.AisMetered()
	}
	if cell.State == "blocked" {
		if cell.Why == "unsupported-kind" {
			return locales.TasksComputerModelHere()
		}
		if cell.Why == "cannot-lead" && cell.Tool != "" {
			return locales.TaskOptionsOnlyIn(cell.Tool)
		}
		return locales.TaskOptionsWhy(strings.ReplaceAll(cell.Why, "-", "_"))
	}
	return ""
}

// autoMetered: on Auto, a cell no computer runs but some runs metered.
func (a *App) autoMetered(choice, effort string) (heyaapi.TaskOptionComputer, bool) {
	if a.taskComputer() != "" || a.taskOptions.Cell(choice, effort, "").State == "ready" {
		return heyaapi.TaskOptionComputer{}, false
	}
	return a.taskOptions.MeteredHost(choice, effort)
}

// exactChoices turns the task-options catalog into the three-column picker's
// choices (ui_pick_steps.go): a model is one row, the account is its Choice and
// the name is its label; makerLabel says the maker. The cells decide each tier
// in tierNote below. A model with nothing usable at all keeps the old whole-row
// grey-out (the same "any" test), so its reason reads under the model name.
func (a *App) exactChoices() []pickChoice {
	var choices []pickChoice
	for _, m := range a.taskOptions.Models {
		var first heyaapi.TaskCell
		any := false
		for _, e := range m.Efforts {
			cell := a.taskOptions.Cell(m.Choice, deref(e), a.taskComputer())
			if first.State == "" {
				first = cell
			}
			if cell.State != "blocked" && (a.taskComputer() != "" || cell.State == "ready") {
				any = true
			} else if _, ok := a.autoMetered(m.Choice, deref(e)); ok {
				any = true
			}
		}
		maker := deref(m.Maker)
		// Only a null effort means the model takes no tier: clicking the model
		// finishes the pick. A null among others is a tier with a readable name
		// (say, below), e.g. the metered account's "默认".
		var tiers []string
		emptyOnly := len(m.Efforts) > 0
		for _, e := range m.Efforts {
			tier := deref(e)
			tiers = append(tiers, tier)
			if tier != "" {
				emptyOnly = false
			}
		}
		if emptyOnly {
			tiers = nil
		}
		note := ""
		if !any {
			note = taskCellNote(first)
		}
		choices = append(choices, pickChoice{account: m.Choice, accountLabel: m.Label,
			maker: maker, makerLabel: a.makerLabel(maker),
			model: m.Selection.ID, name: m.Label, tiers: tiers,
			off: !any, offNote: note, via: a.exactVia(m), reads: modelReads(m), sources: sourceLabels(m)})
	}
	return choices
}

// exactVia is the line under a New task model row: the Agent · 供应商 it runs on here, each with how
// it bills, in the order Auto takes them, the first said 先用 when there are more (docs/app-api.md); past two,
// how many more. Another computer, or a heya without sources:
// how it bills (exactBilling).
func (a *App) exactVia(m heyaapi.TaskOptionModel) string {
	if len(m.Sources) == 0 || (a.taskComputer() != "" && a.taskComputer() != "local") {
		return a.exactBilling(m)
	}
	var parts []string
	for i, s := range m.Sources {
		if i == 2 {
			parts = append(parts, locales.ModelPickerMoreSources(len(m.Sources)-2))
			break
		}
		part := accountName(s.Label)
		if way := agentBilling(s.Billing); way != "" {
			part = locales.ModelPickerSource(part, way)
		}
		if i == 0 && len(m.Sources) > 1 {
			part = fillName(locales.ModelPickerFirstSource, part)
		}
		parts = append(parts, part)
	}
	return strings.Join(parts, locales.CommonListSeparator())
}

// modelReads says how much a model reads at once (需求屏 10): tokens × 0.75 as 汉字, in 万; 未知 where the
// table says null  or an older heya leaves the field out.
func modelReads(m heyaapi.TaskOptionModel) string {
	if m.ContextWindow == nil || *m.ContextWindow <= 0 {
		return locales.ModelPickerReadsUnknown()
	}
	wan := max(1, (*m.ContextWindow*3/4+5000)/10000)
	return locales.ModelPickerReads(strconv.Itoa(wan))
}

// sourceLabels are every Agent · 供应商 a model runs on here, for the menu's search.
func sourceLabels(m heyaapi.TaskOptionModel) string {
	var labels []string
	for _, s := range m.Sources {
		labels = append(labels, s.Label, accountName(s.Label)) // found as said and as shown
	}
	return strings.Join(labels, "\n")
}

// tableReads is modelReads for a model a seat runs (a task's menu lists seats): the table's row with that id,
// else nothing (a model the table does not list says no size rather than 未知).
func (a *App) tableReads(id string) string {
	if a.taskSelection.options == nil || id == "" {
		return ""
	}
	for _, m := range a.taskSelection.options.Models {
		if strings.EqualFold(m.Selection.ID, id) {
			return modelReads(m)
		}
	}
	return ""
}

// exactBilling is how a New task model row bills on the computer picked,
// each way once ("订阅、按量"); the table has no provider names yet (:
// one model is one row since, its providers come with).
func (a *App) exactBilling(m heyaapi.TaskOptionModel) string {
	var ways []string
	for _, e := range m.Efforts {
		cell, way := a.taskOptions.Cell(m.Choice, deref(e), a.taskComputer()), ""
		switch {
		case cell.State == "ready" && cell.Billing != "":
			way = agentBilling(cell.Billing)
		case cell.State == "metered-consent":
			way = agentBilling("metered") // such a cell carries no billing of its own
		default:
			if _, ok := a.autoMetered(m.Choice, deref(e)); ok {
				way = agentBilling("metered") // Auto lands on a computer that bills by use
			}
		}
		if way != "" && !slices.Contains(ways, way) {
			ways = append(ways, way)
		}
	}
	return strings.Join(ways, locales.CommonListSeparator())
}

// taskSelectionTable is New task's model table asked without its draft: a task another computer
// runs has no attachments or folder here, and its menu must not follow what New task has typed so far.
type taskSelectionTable struct {
	options *heyaapi.TaskOptions
	at      time.Time
	loading bool
}

func (a *App) refreshTaskSelectionOptions(c *ui.Context) {
	t := &a.taskSelection
	if t.loading || (!t.at.IsZero() && a.now().Sub(t.at) <= 15*time.Second) {
		c.After(15 * time.Second)
		return
	}
	t.loading, t.at = true, a.now()
	ctx := a.context()
	a.run(func() {
		options, err := a.state.TaskOptions(ctx, url.Values{})
		a.uiUpdate(func() {
			t.loading = false
			// A table with no models (no model directory) is none at all.
			if err == nil {
				if len(options.Models) > 0 {
					t.options = &options
				} else {
					t.options = nil
				}
			}
			a.stateChanged()
		})
	})
	c.After(15 * time.Second)
}

// selectionChoice is the table's key for a task's model: the server's choiceKey, which says one model however a
// computer spells it (「GPT-6-Astra」 and 「gpt-6-astra」 are one row).
func selectionChoice(selection heyaapi.Selection) string {
	return selection.Model.NS + "/" + strings.ToLower(selection.Model.ID)
}

// selectionName says a task's model as people say it: New task's label when the table is here, else the
// model's own name, and its tier after it. A cross-computer exact task has no seat here.
func selectionName(selection heyaapi.Selection, options *heyaapi.TaskOptions) string {
	name := modelName(&selection.Model.ID, selection.Model.ID)
	if options != nil {
		for _, model := range options.Models {
			if model.Choice == selectionChoice(selection) {
				name = model.Label
				break
			}
		}
	}
	if selection.Effort != nil && *selection.Effort != "" {
		name += " · " + effortLabel(*selection.Effort)
	}
	return name
}

// selectionChoices is exactChoices for one computer: a model the table reaches there at all, its
// tiers, and a tier only where that computer runs it ready or billed by use (: marked 按量, the pick asks first).
func (a *App) selectionChoices(computer string) []pickChoice {
	if a.taskSelection.options == nil {
		return nil
	}
	var choices []pickChoice
	for _, model := range a.taskSelection.options.Models {
		var first heyaapi.TaskCell
		any, ready := false, false
		for _, effort := range model.Efforts {
			cell := a.taskSelection.options.Cell(model.Choice, deref(effort), computer)
			if first.State == "" {
				first = cell
			}
			if switchable(cell) {
				any = true
			}
			if cell.State == "ready" {
				ready = true
			}
		}
		// Only billed by use there: the model row says so before its tiers do.
		mark := ""
		if any && !ready {
			mark = locales.AisMetered()
		}
		var tiers []string
		emptyOnly := len(model.Efforts) > 0
		for _, effort := range model.Efforts {
			tier := deref(effort)
			tiers = append(tiers, tier)
			if tier != "" {
				emptyOnly = false
			}
		}
		if emptyOnly {
			tiers = nil
		}
		note := ""
		if !any {
			note = taskCellNote(first)
		}
		maker := deref(model.Maker)
		choices = append(choices, pickChoice{account: model.Choice, accountLabel: model.Label,
			maker: maker, makerLabel: a.makerLabel(maker), model: model.Selection.ID, name: model.Label,
			tiers: tiers, off: !any, offNote: note, mark: mark})
	}
	return choices
}

// handedOnlyChoices are the models Settings lists on this Mac that only a handed-jobs tool has:
// the session's model menu lists seats, which never hold them, so they come from New task's table, greyed with the
// table's reason (「只在 WorkBuddy 里能用，不能主导任务」). A model the menu already has (by id or name) is not added again.
func (a *App) handedOnlyChoices(c *ui.Context, have []pickChoice) []pickChoice {
	a.refreshTaskSelectionOptions(c)
	options := a.taskSelection.options
	if options == nil {
		return nil
	}
	seen := map[string]bool{}
	for _, choice := range have {
		seen[strings.ToLower(choice.model)], seen[strings.ToLower(choice.name)] = true, true
	}
	var choices []pickChoice
	for _, model := range options.Models {
		if seen[strings.ToLower(model.Selection.ID)] || seen[strings.ToLower(model.Label)] {
			continue
		}
		var cell heyaapi.TaskCell
		for _, c := range options.Cells {
			if c.Choice == model.Choice && c.Computer == "local" {
				cell = c
				break
			}
		}
		if cell.Why != "cannot-lead" {
			continue
		}
		maker := deref(model.Maker)
		choices = append(choices, pickChoice{account: model.Choice, accountLabel: cell.Tool, maker: maker, makerLabel: a.makerLabel(maker),
			model: model.Selection.ID, name: model.Label, off: true, offNote: taskCellNote(cell)})
	}
	return choices
}

// switchable is a cell a running task may move to: ready, or billed by use once the owner says yes.
func switchable(cell heyaapi.TaskCell) bool {
	return cell.State == "ready" || cell.State == "metered-consent"
}

// taskSelectionChip is a task on another computer that was started exact: the model and tier the
// owner picked in New task, its menu the same maker → model → tier one, sent with PUT /api/tasks/<id>/seat
// as a selection. A task of this Mac's keeps the seat menu (taskModelChip).
func (a *App) taskSelectionChip(c *ui.Context, task heyaapi.Task) {
	a.refreshTaskSelectionOptions(c)
	options := a.taskSelection.options
	name := selectionName(*task.Selection, options)
	if (task.Status != "running" && task.Status != "idle") || options == nil || len(options.Models) == 0 || !strings.HasPrefix(task.Machine, "peer:") {
		fixedChip(c, nil, name, false)
		return
	}
	computer := strings.TrimPrefix(task.Machine, "peer:")
	choice, effort := selectionChoice(*task.Selection), deref(task.Selection.Effort)
	// The menu's rows carry the table's spelling of the id (the first computer's); the task may spell it otherwise.
	model := task.Selection.Model.ID
	for _, m := range options.Models {
		if m.Choice == choice {
			model = m.Selection.ID
		}
	}
	menu := pickMenu{
		prefs: a.modelPrefs, manage: a.openSettings,
		choices:  a.selectionChoices(computer),
		at:       pickAt{choice, model, effort},
		stage:    true,
		tierRank: exactTierRank,
		tier: func(tier string) string {
			if tier == "" {
				return locales.TaskModelDefault()
			}
			return effortLabel(tier) // 低 中 高, not low medium high
		},
		tierNote: func(account, tier string) (string, bool) {
			cell := a.taskSelection.options.Cell(account, tier, computer)
			return taskCellNote(cell), !switchable(cell)
		},
		pick: func(at pickAt, done bool) {
			a.taskModelMenu = !done
			if at.account == choice && strings.EqualFold(at.model, model) && at.tier == effort {
				return
			}
			var picked *heyaapi.TaskOptionModel
			for i := range options.Models {
				if options.Models[i].Choice == at.account {
					picked = &options.Models[i]
				}
			}
			if picked == nil {
				return
			}
			var tier *string
			if at.tier != "" {
				tier = &at.tier
			}
			selection := heyaapi.Selection{Model: picked.Selection, Effort: tier}
			// Only a metered account runs it there: asked first, the yes for this task and this switch only.
			metered := options.Cell(at.account, at.tier, computer).State == "metered-consent"
			if !switchable(options.Cell(at.account, at.tier, computer)) {
				return
			}
			ctx, id, label := a.context(), task.ID, picked.Label
			a.run(func() {
				if metered && !a.confirm(locales.TaskMeteredTitle(), locales.TaskTeamMeteredConfirm(label), "", locales.CommonContinue()) {
					return
				}
				_ = a.state.SwitchTaskSelection(ctx, id, selection, metered)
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

func (a *App) exactModelChip(c *ui.Context, snapshot appstate.Snapshot) {
	choice, effort := a.exactPick(snapshot)
	label := locales.TaskModelNoAI()
	model := ""
	for _, m := range a.taskOptions.Models {
		if m.Choice == choice {
			label = m.Label
			if effort != "" {
				label += " · " + effortLabel(effort)
			}
			model = m.Selection.ID
		}
	}
	menu := pickMenu{
		prefs: a.modelPrefs, manage: a.openSettings,
		choices: a.exactChoices(),
		at:      pickAt{choice, model, effort},
		// A model with tiers only opens its tier column on the first click;
		// picking a tier (or a model with no tier) is the one pick that sends.
		stage: true,
		// A null effort among real tiers is said plainly instead of as a blank
		// row (or, as before, the model's name repeated).
		tier: func(tier string) string {
			if tier == "" {
				return locales.TaskModelDefault()
			}
			return effortLabel(tier) // 低 中 高, not low medium high
		},
		// The null tier ("默认") goes after every named tier in this menu only;
		// exactTierRank rides on pickMenu.tierRank, other menus keep tierOrder.
		tierRank: exactTierRank,
		// Grey a tier by its cell; on Auto a metered-only tier stays pickable
		// and its row just says 按量 — the billing computer is on the running
		// device chip, so a long host name must not truncate "默认".
		tierNote: func(account, tier string) (string, bool) {
			cell := a.taskOptions.Cell(account, tier, a.taskComputer())
			if _, ok := a.autoMetered(account, tier); ok {
				return locales.AisMetered(), false
			}
			if cell.State == "blocked" || a.taskComputer() == "" && cell.State != "ready" {
				return taskCellNote(cell), true
			}
			return taskCellNote(cell), false
		},
		pick: func(at pickAt, done bool) {
			a.newModel = taskModelPick{at.account, at.model, at.tier}
			// Auto never goes metered by itself; picking it pins that computer and the send still asks.
			if host, ok := a.autoMetered(at.account, at.tier); ok {
				a.newComputer, a.newComputerName = host.ID, host.Name
			}
			a.seatMenu = !done
		},
	}
	menuField(c, kit.IconSpark, locales.TasksOptionWho(), label, false, &a.seatMenu, locales.TaskModelWho(), func() {
		pickSteps(c, &a.browse, menu)
	})
	if !a.seatMenu {
		a.browse.open = false
	}
}
func (a *App) exactComputerChip(c *ui.Context, snapshot appstate.Snapshot) {
	choice, effort := a.exactPick(snapshot)
	pick := a.taskComputer()
	label := locales.TasksComputerAuto()
	for _, computer := range a.taskOptions.Computers {
		if computer.ID == pick {
			label = computer.Name
		}
	}
	menuField(c, kit.IconComputer, locales.TasksOptionComputer(), label, false, &a.computerMenu, locales.TasksComputerTip(), func() {
		auto := a.taskOptions.Cell(choice, effort, "")
		if auto.State != "ready" {
			menuItemOff(c, locales.TasksComputerAuto(), taskCellNote(auto))
		} else if menuItem(c, locales.TasksComputerAuto(), locales.TasksComputerAutoNote(), false, pick == "") {
			a.newComputer = ""
			a.computerMenu = false
		}
		for _, computer := range a.taskOptions.Computers {
			cell := a.taskOptions.Cell(choice, effort, computer.ID)
			if cell.State == "blocked" {
				menuItemOff(c, computer.Name, taskCellNote(cell))
				continue
			}
			note := taskCellNote(cell)
			if note == "" && computer.Self {
				note = locales.TasksComputerHost()
			}
			if menuItem(c, computer.Name, note, false, pick == computer.ID) {
				a.newComputer = computer.ID
				a.newComputerName = computer.Name
				a.computerMenu = false
			}
		}
	})
}

// Exact payloads contain the model identity, never a locally generated account name.
func (a *App) exactRequest(snapshot appstate.Snapshot, r *heyaapi.CreateTaskRequest) heyaapi.TaskCell {
	choice, effort := a.exactPick(snapshot)
	for _, m := range a.taskOptions.Models {
		if m.Choice == choice {
			var tier *string
			if effort != "" {
				tier = &effort
			}
			r.Selection = &heyaapi.Selection{Model: m.Selection, Effort: tier}
			r.Seat = ""
			r.Model = ""
			r.Effort = ""
			r.Kind = ""
		}
	}
	return a.taskOptions.Cell(choice, effort, a.taskComputer())
}

func (a *App) exactMaker() string {
	if a.taskOptions == nil {
		return ""
	}
	for _, m := range a.taskOptions.Models {
		if m.Choice == a.newModel.seat {
			return deref(m.Maker)
		}
	}
	if len(a.taskOptions.Models) > 0 {
		return deref(a.taskOptions.Models[0].Maker)
	}
	return ""
}

func (a *App) submitTask(snapshot appstate.Snapshot, text string, attachments []string) {
	prompt := strings.TrimSpace(text)
	if (prompt == "" && len(attachments) == 0) || a.taskCreating {
		return
	}
	// No title: heya stands the first line (or attachment) in until the task names itself.
	seat := a.taskSeat(snapshot)
	request := heyaapi.CreateTaskRequest{Autopilot: a.newAutopilot && !a.lock.on && (a.newComputer == "" || a.newComputer == "local"), Prompt: prompt, Cwd: a.newDir, Seat: seat, Allow: a.taskAllow(snapshot), Attachments: attachments, Computer: a.taskComputer()}
	// A locked task is locked to its seat's maker; its own model stays that maker's.
	pick := a.withTaskModel(snapshot, &request)
	if !a.lockRequest(&request, snapshot) {
		return
	}
	var exactCell heyaapi.TaskCell
	if a.taskOptions != nil {
		exactCell = a.exactRequest(snapshot, &request)
		if exactCell.State == "blocked" || request.Computer == "" && exactCell.State != "ready" {
			a.setTaskFormErr(taskCellNote(exactCell))
			return
		}
	}
	a.taskCreating = true
	a.taskFormErr = ""
	ctx := a.context()
	a.run(func() {
		if exactCell.State == "metered-consent" {
			if !a.confirm(locales.TaskMeteredTitle(), locales.TaskOptionsMetered(), "", locales.CommonContinue()) {
				a.uiUpdate(func() { a.taskCreating = false })
				return
			}
			request.MeteredOK = true
		}
		if request.Autopilot {
			request.Computer = "local"
		}
		id, err := a.state.CreateTask(ctx, request)
		a.uiUpdate(func() {
			a.taskCreating = false
			if err != nil {
				a.setTaskFormErr(err.Error())
				return
			}
			a.taskFormErr = ""
			// The dispatch picked is this task's only: the
			// next one is back on 默认, the settings' order.
			a.newAllow = nil
			a.newAutopilot = false
			// So is the computer: the next one is placed again.
			a.newComputer, a.newComputerName = "", ""
			// A pick for this task only goes back to the one kept.
			if a.seatOnce {
				a.seatOnce, a.newSeat, a.newModel = false, "", taskModelPick{}
				a.loadSeat()
			} else if request.Lock == nil {
				if request.Selection != nil {
					a.saveSeat("", a.newModel)
				} else {
					a.saveSeat(seat, pick)
				}
			}
			if request.Lock != nil {
				a.lock = newTaskLock{options: a.lock.options}
			}
			a.sentFrom(&a.newDraft, prompt, attachments)
			a.startedTask, a.startedAt = id, time.Time{}
		})
	})
}
