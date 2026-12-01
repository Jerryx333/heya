package main

import (
	"fmt"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"
)

const selAutopilot = "autopilot"

type autopilotViewState struct {
	report   *heyaapi.AutopilotReport
	selected map[int64]*bool
	results  []heyaapi.AutopilotCloseResult
	err      string
	busy     bool
}

func (a *App) taskAutopilot(c *ui.Context, detail *heyaapi.TaskDetail, kept bool) {
	auto := detail.Autopilot
	if auto == nil {
		return
	}
	enabled := auto.Enabled
	ui.Checkbox(c, &enabled, locales.AutopilotMode()).Disabled(kept || !auto.Editable).OnChange(func() {
		id, ctx := detail.Task.ID, a.context()
		a.run(func() {
			err := a.state.SetTaskAutopilot(ctx, id, enabled)
			a.uiUpdate(func() {
				if a.autopilotErrors == nil {
					a.autopilotErrors = make(map[int64]string)
				}
				delete(a.autopilotErrors, id)
				if err != nil {
					a.autopilotErrors[id] = err.Error()
				}
			})
		})
	})
	if err := a.autopilotErrors[detail.Task.ID]; err != "" {
		kit.ErrorRow(c, err)
	}
	if len(auto.Grants) > 0 {
		ui.Text(c, locales.AutopilotGranted()).Bold()
		for _, grant := range auto.Grants {
			ui.Text(c, fmt.Sprintf("%s · %s", clockText(grant.At), grant.Summary)).Wrap()
		}
	}
}

func (a *App) selectAutopilotReport() {
	a.sel = selAutopilot
	a.state.CloseTaskView()
	a.autopilot = autopilotViewState{busy: true, selected: make(map[int64]*bool)}
	ctx := a.context()
	a.run(func() {
		report, err := a.state.AutopilotReport(ctx)
		a.uiUpdate(func() {
			a.autopilot.busy = false
			a.autopilot.report = report
			if err != nil {
				a.autopilot.err = err.Error()
			}
		})
	})
}

func (a *App) autopilotReportPane(c *ui.Context) {
	view := &a.autopilot
	ui.Scroll(c).Grow(1).Padding(24, 24).Children(func() {
		ui.Column(c).FillWidth().Gap(12).Children(func() {
			if kit.OutlineButton(c, locales.CommonBack()).Clicked() {
				a.selectToday()
			}
			ui.Text(c, locales.AutopilotReport()).FontSize(kit.FontTitle).Bold()
			switch {
			case view.err != "":
				kit.ErrorRow(c, view.err)
			case view.busy:
				a.spinner(c)
			case view.report == nil:
				ui.Text(c, locales.AutopilotEmpty())
			}
			if view.report != nil {
				a.autopilotReportSections(c, view)
			}
			for _, row := range view.results {
				ui.Textf(c, "#%d · %s", row.ID, kit.Fallback(row.Why, locales.AutopilotClosed())).Wrap()
			}
		})
	})
}

func (a *App) autopilotReportSections(c *ui.Context, view *autopilotViewState) {
	report := view.report
	ui.Text(c, report.Date)
	ui.Text(c, locales.AutopilotDone()).Bold()
	var selected []int64
	for _, item := range report.Done {
		checked := view.selected[item.TaskID]
		if checked == nil {
			checked = new(bool)
			view.selected[item.TaskID] = checked
		}
		ui.Checkbox(c, checked, fmt.Sprintf("#%d · %s", item.TaskID, item.Title))
		if *checked {
			selected = append(selected, item.TaskID)
		}
		if item.Evidence != "" && kit.CompactOutlineButton(c, locales.AutopilotEvidence()).Clicked() {
			a.showOutputs(item.TaskID)
		}
	}
	if len(report.Done) != 0 && kit.OutlineButton(c, locales.AutopilotCloseSelected()).Disabled(view.busy || len(selected) == 0).Clicked() {
		view.busy = true
		ctx := a.context()
		a.run(func() {
			results, err := a.state.CloseAutopilotTasks(ctx, report.Date, selected)
			a.uiUpdate(func() {
				view.busy = false
				view.results = results
				clear(view.selected)
				if err != nil {
					view.err = err.Error()
				}
			})
		})
	}
	ui.Text(c, locales.AutopilotGranted()).Bold()
	for _, grant := range report.Granted {
		ui.Textf(c, "#%d · %s", grant.TaskID, grant.Summary).Wrap()
	}
	for _, section := range []struct {
		title string
		items []heyaapi.AutopilotItem
	}{{locales.AutopilotHeld(), report.Held}, {locales.AutopilotFailed(), report.Failed}} {
		ui.Text(c, section.title).Bold()
		for _, item := range section.items {
			if kit.CompactOutlineButton(c, fmt.Sprintf("#%d · %s", item.TaskID, item.Title)).Clicked() {
				a.selectTask(item.TaskID)
			}
			ui.Text(c, item.Why).Wrap()
		}
	}
}
