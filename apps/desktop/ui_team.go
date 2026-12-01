package main

import (
	"fmt"
	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"
	"strings"

	"github.com/egoist/mygo/ui"
)

const tabAIs = "ais"

func teamLanes() []struct{ key, label string } {
	return []struct{ key, label string }{{"write", locales.TeamWrite()}, {"review", locales.TeamReview()}, {"draft", locales.TeamDraft()}}
}

func (a *App) changeTeam(method, path string, body map[string]any) {
	ctx := a.context()
	a.run(func() { a.state.ChangeTeam(ctx, method, path, body) })
}
func singleSubscription(view appstate.TeamView) bool {
	if view.AIs == nil || len(view.AIs.Sources) != 1 {
		return false
	}
	source := view.AIs.Sources[0]
	if source.Kind != "account" || len(source.Models) == 0 {
		return false
	}
	for _, model := range source.Models {
		if model.Cost == nil || *model.Cost != "subscription" {
			return false
		}
	}
	return true
}
func aiLabel(view appstate.TeamView, seat string) string {
	if view.AIs != nil {
		for _, source := range view.AIs.Sources {
			for _, model := range source.Models {
				if model.Seat == seat {
					label := model.Label
					if model.Paused || source.Paused {
						label = locales.TeamPaused(label)
					}
					return label
				}
			}
		}
	}
	return seat
}
func ruleOrderText(view appstate.TeamView, seats []string) string {
	labels := make([]string, len(seats))
	for i, seat := range seats {
		labels[i] = aiLabel(view, seat)
	}
	if len(labels) == 0 {
		return locales.TeamNone()
	}
	joined := labels[0]
	for _, label := range labels[1:] {
		joined = glue(glue(joined, locales.TeamNext()), label)
	}
	return fillName(locales.TeamOrder, joined)
}

// ruleSwitches is the 通用规则 card under 分工 ( ④a, 需求屏 8): the
// cross-vendor review guard, from the team policy, and the connected
// computer's 主导不动手 and 隐私遮罩, read and written as 通用 does
// (通用 keeps them too until  takes them away). A friend's single
// subscription has no other provider to review, so no guard row.
func (a *App) ruleSwitches(c *ui.Context, view appstate.TeamView, simple bool) {
	a.switchesWanted()
	f, p := &a.switches, kit.Colors(c.Theme().Dark)
	unsupported := a.dispatchUnsupported()
	// 12/14, as the cards beside it ( ④c1).
	row := func(body func()) { ui.Column(c).Padding(12, 14).FillWidth().Children(body) }
	seatSection(c, locales.AiCardSwitches(), locales.AiCardSwitchesNote(), func() {
		if policy := view.Policy; policy != nil && !simple && !unsupported {
			row(func() {
				switchLine(c, locales.AiSwitchGuard(), locales.AiSwitchGuardNote(), policy.Guards["cross-vendor-review"], view.Busy, func(on bool) {
					a.changeTeam("POST", "/app/team/guard", map[string]any{"guard": "cross-vendor-review", "enabled": on, "expectedUpdatedAt": policy.UpdatedAt})
				})
			})
			kit.NavRule(c)
		}
		if !unsupported {
			row(func() {
				a.switchRow(c, heyaapi.SwitchHandsoff, locales.AiSwitchHandsoff(), locales.AiSwitchHandsoffNote(), f.value.Handsoff)
			})
			kit.NavRule(c)
		}
		row(func() {
			a.switchRow(c, heyaapi.SwitchPrivacyMask, locales.SwitchesPrivacy(), locales.AiSwitchPrivacyNote(), f.value.PrivacyMask)
		})
		if f.value.Machine != "" || f.busy || f.failed {
			kit.NavRule(c)
			ui.Row(c).Padding(12, 14).Gap(8).FillWidth().AlignItems(ui.Center).Children(func() {
				if f.value.Machine != "" {
					ui.Text(c, locales.SwitchesMachine(f.value.Machine)).FontSize(kit.FontBody).TextColor(p.Ink3).Grow(1).Shrink(1)
				}
				a.switchesTrouble(c)
			})
		}
	})
}

// laneVerb names a lane in one-line summaries: 「Codex 做｜Codex 只读 检查」.
func laneVerb() map[string]string {
	return map[string]string{"write": locales.TeamDo(), "review": locales.TeamReview(), "draft": locales.TeamDraft()}
}

// teamMoreOpen reads and flips the team page's 点开看全 toggles (by lane key, or "recent").
func (a *App) teamMoreToggle(c *ui.Context, key, closed, label string) bool {
	if a.teamMore == nil {
		a.teamMore = map[string]bool{}
	}
	text := closed
	if a.teamMore[key] {
		text = locales.TeamFold()
	}
	if kit.AccentTextButton(c, text).Label(label).Clicked() {
		a.teamMore[key] = !a.teamMore[key]
	}
	return a.teamMore[key]
}

// defaultReason: picks that just followed the default split need no reason
// on the team page. heya marks them (ByDefault), whatever language the
// reason is in; picks kept from before are told by their Chinese words, and
// older tasks still carry 「沿用原有分工」.
func defaultReason(lane heyaapi.PickLane) bool {
	reason := lane.Reason
	return lane.ByDefault || reason == "" || strings.Contains(reason, "默认分工") || reason == "沿用原有分工" // l10n:content 匹配服务端发来的文字
}

// recentPickLine sums up one auto pick: 「Codex 做 · Codex 只读 检查 · OpenCode 起草」 (· as everywhere,  细节普查), and
// the reasons that differ from the default split.
func recentPickLine(view appstate.TeamView, recent heyaapi.RecentPick) (string, string) {
	var parts, reasons []string
	for _, lane := range teamLanes() {
		chosen := recent.Pick.Lanes[lane.key]
		if chosen.Seat != nil {
			parts = append(parts, aiLabel(view, *chosen.Seat)+" "+laneVerb()[lane.key])
		}
		if !defaultReason(chosen) {
			reasons = append(reasons, laneVerb()[lane.key]+locales.CommonLabelSeparator()+chosen.Reason)
		}
	}
	return recent.Title + locales.CommonLabelSeparator() + strings.Join(parts, " · "), strings.Join(reasons, locales.CommonClauseSeparator())
}

// unusualPicks keeps the picks that did not just follow the default split
//: a rule, a named AI, a guard or Heya's own choice. Picks made while
// handing work over was off say nothing new either.
func unusualPicks(recent []heyaapi.RecentPick) []heyaapi.RecentPick {
	var out []heyaapi.RecentPick
	for _, item := range recent {
		if item.Pick.By == "named" || item.Pick.By == "rule" {
			out = append(out, item)
			continue
		}
		if item.Pick.By == "off" {
			continue
		}
		for _, lane := range item.Pick.Lanes {
			if !defaultReason(lane) {
				out = append(out, item)
				break
			}
		}
	}
	return out
}

// recentSection lists the latest picks that differ from the default split,
// one line each; three show, the rest open on demand.
func (a *App) recentSection(c *ui.Context, view appstate.TeamView) {
	recent := unusualPicks(view.Policy.Recent)
	p := kit.Colors(c.Theme().Dark)
	aiCardPart(c, locales.TeamRecent(), locales.TeamRecentNote(), func() {
		shown := recent
		if len(recent) > 3 && !a.teamMore["recent"] {
			shown = recent[:3]
		}
		for i, item := range shown {
			if i > 0 {
				kit.NavRule(c)
			}
			line, why := recentPickLine(view, item)
			ui.Column(c).Padding(6, 0).Gap(3).Children(func() {
				ui.Text(c, line).FontSize(kit.FontBody).TextColor(p.Ink).LineHeight(1.4).Pretty()
				if why != "" {
					ui.Text(c, why).FontSize(kit.FontCaption).TextColor(p.Ink3).LineHeight(1.4).Pretty()
				}
			})
		}
		if len(recent) > 3 {
			ui.Row(c).Children(func() {
				a.teamMoreToggle(c, "recent", locales.TeamMore(len(recent)-3), locales.TeamRecentAll())
			})
		}
	})
}

// teamRuleRow is one rule in the 规则 block: its name, the order it hands the
// work in and how often it was used, with a ⋯ menu at the row's end (改, and
// 删除… last, red: heya keeps no deleted rule to bring back).
func (a *App) teamRuleRow(c *ui.Context, view appstate.TeamView, rule heyaapi.TeamRule) {
	p := kit.Colors(c.Theme().Dark)
	ui.Row(c).FillWidth().Padding(12, 14).Gap(12).AlignItems(ui.Center).Children(func() {
		ui.Column(c).Grow(1).Shrink(1).Gap(4).Children(func() {
			ui.Text(c, rule.Kind).FontSize(kit.FontBody).Bold().TextColor(p.InkStrong)
			kit.TeamText(c, ruleOrderText(view, rule.Seats))
		})
		ui.Text(c, locales.TeamUses(rule.Uses)).FontSize(kit.FontCaption).TextColor(p.Ink3).Shrink(0)
		chip, open := a.agentCardMenu(c, fmt.Sprintf("rule:%d", rule.ID), locales.TeamRuleMenu(rule.Kind))
		kit.ChipMenu(c, chip, open, func() {
			if kit.AgentMenuItem(c, locales.TeamEdit(), locales.TeamEditLabel(rule.Kind), view.Busy) {
				*open = false
				revision := rule.Revision
				a.teamForm = teamForm{open: true, ready: true, id: rule.ID, revision: &revision, kind: rule.Kind, lane: rule.Lane, seats: append([]string(nil), rule.Seats...)}
			}
			menuRule(c)
			if kit.AgentMenuItemInk(c, locales.TeamDeleteMenu(), locales.TeamDeleteLabel(rule.Kind), "", p.Danger, view.Busy) {
				*open = false
				ctx := a.context()
				a.run(func() {
					if a.askDanger(locales.TeamDeleteTitle(), locales.TeamDeleteQuestion(rule.Kind), "", locales.TeamDeleteButton()) {
						a.state.ChangeTeam(ctx, "DELETE", fmt.Sprintf("/app/team/rules/%d", rule.ID), map[string]any{"expectedRevision": rule.Revision})
					}
				})
			}
		})
	})
}
