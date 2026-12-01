package main

import (
	"fmt"
	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"
	"slices"
	"strings"

	"github.com/egoist/mygo/ui"
)

type teamForm struct {
	baseRules             []heyaapi.TeamRule
	requestID             *int
	open, ready, busy     bool
	draftFailed           bool
	text, kind, lane, err string
	seats                 []string
	id                    int64
	revision              *int
}

// Revision is captured when the card opens, never silently adopted at Save.
func (a *App) ruleRevision() {
	f := &a.teamForm
	if f.id != 0 {
		return
	}
	f.revision = nil
	for _, rule := range f.baseRules {
		if rule.Kind == strings.TrimSpace(f.kind) && rule.Lane == f.lane {
			r := rule.Revision
			f.revision = &r
			return
		}
	}
}
func (a *App) teamRuleModal(c *ui.Context) {
	f := &a.teamForm
	if !f.open {
		return
	}
	view := a.state.Snapshot().Team
	p := kit.Colors(c.Theme().Dark)
	kit.ThemedDialog(c, &f.open, func(panel ui.Element) {
		panel.Label(locales.TeamRuleTitle())
		ui.Column(c).Width(480).Gap(12).Children(func() {
			ui.Text(c, locales.TeamRuleTitle()).FontSize(kit.FontSection).Bold().TextColor(p.InkStrong)
			if !f.ready {
				kit.TeamText(c, locales.TeamRuleExplain())
				kit.FieldInput(c, &f.text, locales.TeamRuleRequirement()).FillWidth().Label(locales.TeamRuleRule()).Disabled(f.busy)
				if kit.PrimaryButton(c, locales.TeamRuleGenerate()).Disabled(f.busy || strings.TrimSpace(f.text) == "").Clicked() {
					f.busy, f.err, f.draftFailed = true, "", false
					f.requestID = new(int)
					requestID := f.requestID
					ctx, text := a.context(), f.text
					a.run(func() {
						draft, err := a.state.DraftTeamRule(ctx, text)
						a.uiUpdate(func() {
							f := &a.teamForm
							if f.requestID != requestID || !f.open {
								return
							}
							f.busy = false
							if err != nil || draft.Error != "" {
								f.draftFailed = true
								return
							}
							f.kind, f.lane, f.seats, f.ready = draft.Kind, draft.Lane, draft.Seats, true
							a.ruleRevision()
						})
						a.stateChanged()
					})
				}
			} else {
				oldKind, oldLane := f.kind, f.lane
				kit.FieldInput(c, &f.kind, locales.TeamRuleKindPlaceholder()).FillWidth().Label(locales.TeamRuleKind()).Disabled(f.busy)
				ui.Row(c).Gap(8).Children(func() {
					for _, lane := range teamLanes() {
						if pickChip(c, lane.label, f.lane == lane.key).Disabled(f.busy).Clicked() {
							f.lane = lane.key
						}
					}
				})
				if f.kind != oldKind || f.lane != oldLane {
					a.ruleRevision()
				}
				kit.TeamText(c, ruleOrderText(view, f.seats))
				for i, name := range f.seats {
					ui.Row(c).Gap(8).AlignItems(ui.Center).Children(func() {
						ui.Text(c, aiLabel(view, name)).FontSize(kit.FontBody).TextColor(p.Ink).Grow(1)
						if kit.CompactOutlineButton(c, locales.TeamRuleUp()).Label(locales.TeamRuleMoveLabel(i)).Disabled(f.busy || i == 0).Clicked() {
							f.seats[i-1], f.seats[i] = f.seats[i], f.seats[i-1]
						}
						if kit.CompactOutlineButton(c, locales.TeamRuleRemove()).Label(locales.TeamRuleRemoveLabel(name)).Disabled(f.busy).Clicked() {
							f.seats = append(slices.Clone(f.seats[:i]), f.seats[i+1:]...)
						}
					})
				}
				open := a.modelMenus["team-rule-add"]
				if open == nil {
					open = new(bool)
					a.modelMenus["team-rule-add"] = open
				}
				menuChip(c, nil, locales.TeamRuleAdd(), open, locales.TeamRuleOrder(), func() {
					if view.AIs == nil {
						return
					}
					for _, source := range view.AIs.Sources {
						for _, model := range source.Models {
							if slices.Contains(f.seats, model.Seat) {
								continue
							}
							if source.Paused || model.Paused || f.busy {
								menuItemOff(c, model.Label, locales.TeamRulePaused())
								continue
							}
							if why := ruleSeatOff(model, f.lane); why != "" {
								menuItemOff(c, model.Label, why)
								continue
							}
							if menuItem(c, model.Label, "", false, false) {
								f.seats = append(f.seats, model.Seat)
								*open = false
							}
						}
					}
				})
				if name := ruleSeatsOff(view, f.lane, f.seats); name != "" {
					ui.Text(c, locales.TeamRuleUnavailable(aiLabel(view, name))).FontSize(kit.FontBody).TextColor(p.Danger)
				}
				kit.TeamText(c, locales.TeamRuleSaveNote())
			}
			if f.err != "" || f.draftFailed {
				text := f.err
				if f.draftFailed {
					text = locales.TeamRuleFailed()
				}
				ui.Text(c, text).FontSize(kit.FontBody).TextColor(p.Danger)
			}
			ui.Row(c).Gap(8).Justify(ui.End).Children(func() {
				if kit.OutlineButton(c, locales.TeamRuleCancel()).Disabled(f.busy).Clicked() {
					f.open = false
				}
				if f.ready && kit.PrimaryButton(c, locales.TeamRuleSave()).Disabled(f.busy || view.Busy || strings.TrimSpace(f.kind) == "" || len(f.seats) == 0 || ruleSeatsOff(view, f.lane, f.seats) != "").Clicked() {
					a.saveTeamForm()
				}
			})
		})
	})
}

// ruleSeatOff says why a rule cannot name this AI; heya refuses the same ones at save.
func ruleSeatOff(model heyaapi.AIModel, lane string) string {
	if !model.Dispatchable {
		return locales.TeamRuleNotDispatchable()
	}
	if lane == "write" && !model.CanWrite {
		return locales.TeamRuleReadOnly()
	}
	return ""
}

// ruleSeatsOff names the first AI in the rule that cannot take this kind of work, one the list no longer has included.
func ruleSeatsOff(view appstate.TeamView, lane string, seats []string) string {
	if view.AIs == nil {
		return ""
	}
	for _, seat := range seats {
		known := false
		for _, source := range view.AIs.Sources {
			for _, model := range source.Models {
				if model.Seat == seat {
					known = ruleSeatOff(model, lane) == ""
				}
			}
		}
		if !known {
			return seat
		}
	}
	return ""
}
func (a *App) saveTeamForm() {
	f := &a.teamForm
	a.ruleRevision()
	body := map[string]any{"kind": strings.TrimSpace(f.kind), "lane": f.lane, "seats": slices.Clone(f.seats), "expectedRevision": f.revision}
	path := "/app/team/rules"
	if f.id != 0 {
		path = fmt.Sprintf("%s/%d", path, f.id)
	}

	f.busy = true
	f.requestID = new(int)
	requestID := f.requestID
	ctx := a.context()
	a.run(func() {
		ok := a.state.ChangeTeam(ctx, "POST", path, body)
		a.uiUpdate(func() {
			f := &a.teamForm
			if f.requestID != requestID {
				return
			}
			f.busy = false
			if ok {
				f.open = false
				return
			}
			f.err = a.state.Snapshot().Team.Error
			// A conflict closes the stale editor. The refreshed rule must be opened anew.
			if strings.Contains(f.err, "这条刚被改过") { // l10n:content 匹配服务端发来的文字
				f.open = false
				f.text = ""
				f.id = 0
				f.revision = nil
			}
		})
		a.stateChanged()
	})
}
