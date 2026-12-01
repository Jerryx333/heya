package main

import (
	"fmt"
	"heya/apps/desktop/locales"
	"time"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
)

// A task's plan (, 计划清单): the acceptance steps the
// task reported when it started. Its row says how far it is, 2/5, before the
// rest of its second line; the task page lists the steps under the title, the
// done ones checked and faint, as GitHub's task lists and Linear's sub-issues
// show progress: a count and a thin bar, no colour of its own (: no
// green). A task that reported none shows nothing.

// planCount pairs the step count with a compact bar, without suggesting an
// elapsed-time estimate or replacing the task's actual lifecycle state.
func planCount(c *ui.Context, task heyaapi.Task) {
	if task.Plan == nil || task.Plan.Total <= 0 {
		return
	}
	p := kit.Colors(c.Theme().Dark)
	ink := p.Ink2
	if task.Plan.Done == task.Plan.Total {
		ink = p.Ink3
	}
	ui.Row(c).Gap(5).AlignItems(ui.Center).
		Tooltip(locales.TaskPlanProgress(task.Plan.Done, task.Plan.Total)).Children(func() {
		ui.Box(c).Width(28).Children(func() { planBar(c, task.Plan, p) })
		ui.Text(c, planFraction(task.Plan)).Font("monospace").FontSize(kit.FontCaption).TextColor(ink).SingleLine()
	})
}

// planFraction is 2/5, or Called off when every step left was called off and none was done.
func planFraction(plan *heyaapi.TaskPlan) string {
	if plan.Total == 0 && plan.Dropped > 0 {
		return locales.TaskPlanDropped()
	}
	return fmt.Sprintf("%d/%d", plan.Done, plan.Total)
}

// taskPlanChip is the plan folded to one short piece at the end of the state
// line: 计划 6/7, its bar and a chevron, no card of
// its own. It opens folded; a click shows
// the steps under the line and folds them again.
func (a *App) taskPlanChip(c *ui.Context, task heyaapi.Task) {
	plan := task.Plan
	if plan == nil || len(plan.Steps) == 0 {
		return
	}
	p := kit.Colors(c.Theme().Dark)
	folded := !a.planOpen[task.ID]
	label, chevron := locales.TaskPlanFold(), "⌄"
	if folded {
		label, chevron = locales.TaskPlanShow(), "›"
	}
	chip := ui.ButtonBase(c).Label(label).Grow(1).MaxWidth(320).Padding(2, 6).Radius(5)
	if chip.Hovered() {
		chip.Background(p.Hover)
	}
	chip.Children(func() {
		ui.Row(c).FillWidth().Gap(6).AlignItems(ui.Center).Children(func() {
			ui.Text(c, locales.TaskPlanTitle()).FontSize(kit.FontCaption).TextColor(p.Ink2).SingleLine()
			ui.Text(c, planFraction(plan)).Font("monospace").FontSize(kit.FontCaption).TextColor(p.Ink2).SingleLine()
			planBar(c, plan, p)
			ui.Text(c, chevron).FontSize(kit.FontCaption).TextColor(p.Ink3)
		})
	})
	if chip.Clicked() {
		a.planOpen[task.ID] = folded
	}
}

// taskPlanView is what goes under the state line: the plan's steps once the
// chip is opened, a click anywhere on them folding them again, and
// what runs once the task is done.
func (a *App) taskPlanView(c *ui.Context, task heyaapi.Task) {
	p := kit.Colors(c.Theme().Dark)
	if plan := task.Plan; plan != nil && len(plan.Steps) > 0 && a.planOpen[task.ID] {
		card := ui.ButtonBase(c).Label(locales.TaskPlanFold()).FillWidth().Margin(2, 0, 0, 0).Children(func() {
			ui.Column(c).FillWidth().Gap(5).Padding(8, 12).Radius(kit.RadiusControl).Background(p.Card2).Children(func() {
				planSteps(c, plan.Steps, p, false, taskMoving(task))
			})
		})
		if card.Clicked() {
			a.planOpen[task.ID] = false
		}
		a.planEarlierView(c, task.ID, plan.Earlier, p)
	}
	for _, then := range task.Then {
		ui.Text(c, locales.TaskPlanThen(int(then.ID), then.Title)).FontSize(kit.FontCaption).TextColor(p.Ink2).SingleLine()
	}
}

// planSteps lists a plan's steps: done ones checked and faint, called-off ones faint and marked;
// faint draws a whole earlier round in the third ink. `moving`: the task is at work now, so its first
// unticked step is marked 进行中 in a different shape, never green.
func planSteps(c *ui.Context, steps []heyaapi.PlanStep, p kit.Palette, faint bool, moving bool) {
	current := planCurrentIndex(steps, moving && !faint)
	for i, step := range steps {
		ui.Row(c).Key(struct {
			Index int
			Text  string
		}{i, step.Text}).Gap(8).AlignItems(ui.Start).Children(func() {
			unverified := step.Acceptance != nil && step.Acceptance.Kind == "unverified"
			completion := planBox(c, step.Done, i == current, p)
			ink := p.Ink
			if step.Done {
				ink = p.Ink.Mix(p.Ink3, completion)
			}
			if step.Dropped || faint || unverified {
				ink = p.Ink3
			}
			text := step.Text
			if step.Dropped {
				text += " · " + locales.TaskPlanDropped()
			}
			if unverified {
				text += " · " + locales.TaskPlanUnverified() + ": " + step.Acceptance.Reason
			}
			label := ui.Text(c, text).FontSize(kit.FontBody).TextColor(ink).LineHeight(1.4).Pretty().Grow(1)
			if a := step.Acceptance; a != nil {
				if a.Kind == "check" {
					label.Tooltip(locales.TaskPlanChecked() + ": " + a.Command + "\n" + a.Output)
				}
				if a.Kind == "evidence" {
					label.Tooltip(locales.TaskPlanEvidence() + ": " + a.Path)
				}
			}
		})
	}
}

// planCurrentIndex is the step being worked on: the first unticked one while
// the task moves, -1 otherwise.
func planCurrentIndex(steps []heyaapi.PlanStep, moving bool) int {
	if !moving {
		return -1
	}
	for i, step := range steps {
		if !step.Done && !step.Dropped {
			return i
		}
	}
	return -1
}

// planEarlierView is the rounds reported before this plan, folded to one line under the card until opened,
// so a task that re-planned shows what it did before instead of seeming to go back from 5/5 to 0/4.
func (a *App) planEarlierView(c *ui.Context, id int64, rounds []heyaapi.PlanRound, p kit.Palette) {
	if len(rounds) == 0 {
		return
	}
	open := a.planEarlier[id]
	label := locales.TaskPlanEarlier(len(rounds))
	chevron := "›"
	if open {
		chevron = "⌄"
	}
	row := ui.ButtonBase(c).Label(label).Margin(2, 0, 0, 2).Children(func() {
		ui.Row(c).Gap(6).AlignItems(ui.Center).Children(func() {
			ui.Text(c, label).FontSize(kit.FontCaption).TextColor(p.Ink2)
			ui.Text(c, chevron).FontSize(kit.FontCaption).TextColor(p.Ink3)
		})
	})
	if row.Clicked() {
		a.planEarlier[id] = !open
	}
	if !open {
		return
	}
	ui.Column(c).FillWidth().Gap(10).Padding(10, 12).Radius(kit.RadiusControl).Background(p.Card2).Children(func() {
		for i := len(rounds) - 1; i >= 0; i-- {
			round := rounds[i]
			ui.Column(c).Key(i).FillWidth().Gap(6).Children(func() {
				ui.Text(c, locales.TaskPlanRound(fmt.Sprint(i+1), fmt.Sprint(round.Done), fmt.Sprint(round.Total))).FontSize(kit.FontCaption).Bold().TextColor(p.Ink2)
				planSteps(c, round.Steps, p, true, false)
			})
		}
	})
}

// planBar is a thin bar the width of what is left of the line, filled as far as the steps are done.
func planBar(c *ui.Context, plan *heyaapi.TaskPlan, p kit.Palette) {
	ui.Row(c).Grow(1).Height(4).Radius(2).Background(p.Line).Children(func() {
		if plan.Done > 0 {
			ui.Box(c).Grow(float32(plan.Done)).Height(4).Radius(2).Background(p.Ink2)
		}
		if rest := plan.Total - plan.Done; rest > 0 {
			ui.Box(c).Grow(float32(rest)).Height(4)
		}
	})
}

// planBox is a step's square: filled with the check cut out when done, an outline when not, and a
// dot inside the outline for the step being worked on now (: a shape, not green).
func planBox(c *ui.Context, done bool, current bool, p kit.Palette) float32 {
	box := ui.Box(c).Size(15, 15).Radius(4).Margin(2, 0, 0, 0).Unselectable()
	wasDone := ui.Local(box, "completed", func() bool { return done })
	if done && !*wasDone && !c.Preferences().ReduceMotion {
		box.Jump("completion-scale", 0.8)
		box.Jump("completion-stroke", 0)
	}
	*wasDone = done
	if !done {
		box.Jump("completion-scale", 1)
		box.Jump("completion-stroke", 1)
	}
	scale := box.AnimateTo("completion-scale", 1, kit.ControlSpring)
	stroke := box.AnimateTo("completion-stroke", 1, ui.Animation{Duration: 300 * time.Millisecond, Ease: ui.Linear})
	if done {
		box.Scale(scale, scale).Background(p.Ink2)
		if stroke >= 1 {
			box.Children(func() { ui.Icon(c, kit.IconCheck).FontSize(10).TextColor(p.Card).Margin(ui.Auto) })
		} else {
			box.DrawOver(func(pt *ui.Painter, r ui.Rect) {
				// Match iconCheck's 24-unit path in its existing 10-point box.
				x, y, unit := r.X+2.5, r.Y+2.5, float32(10.0/24)
				path := (&ui.Path{}).MoveTo(x+4*unit, y+12*unit).
					LineTo(x+9*unit, y+17*unit).LineTo(x+20*unit, y+6*unit).
					Cap(ui.RoundCap).Join(ui.RoundJoin).Trim(0, stroke)
				pt.StrokePath(path, 2*unit, p.Card)
			})
		}
		return stroke
	}
	box.Border(1.25, p.Ink3)
	if current {
		box.Children(func() {
			ui.Box(c).Size(7, 7).Radius(4).Background(p.Ink2).Margin(ui.Auto)
		})
	}
	return 1
}

// waitingWord is the word of a task waiting on the owner: Question when its
// report asks something only the owner can answer, 「问你：」.
func waitingWord(task heyaapi.Task) string {
	if task.Incomplete && !task.Decide {
		return locales.NavWaiting()
	}
	if task.Asks {
		return locales.TaskPlanQuestion()
	}
	return locales.TaskPlanNeeds()
}
