package main

import (
	"context"
	"strings"
	"time"

	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"

	"github.com/egoist/mygo/ui"
)

const orderRunRefresh = 3 * time.Second

type orderRunPanel struct {
	selected, loaded int64
	observed         int64
	data             *heyaapi.OrderRunRecords
	loading, failed  bool
	readAt           time.Time
}

func (a *App) loadOrderRuns(task, order int64, panel *orderRunPanel) {
	if a.state == nil || panel.loading {
		return
	}
	panel.loading = true
	selected := panel.selected
	a.run(func() {
		ctx, cancel := context.WithTimeout(a.context(), 10*time.Second)
		defer cancel()
		data, err := a.state.OrderRuns(ctx, task, order, selected)
		a.uiUpdate(func() {
			panel.loading, panel.failed, panel.readAt = false, err != nil, time.Now()
			panel.loaded = selected
			if err == nil {
				panel.data = &data
			}
		})
	})
}

func (a *App) orderRunsView(c *ui.Context, task int64, order heyaapi.TaskOrder) bool {
	p := kit.Colors(c.Theme().Dark)
	line := func(value string) {
		ui.Text(c, value).FontSize(kit.FontCaption).TextColor(p.Ink2).Pretty()
	}
	if a.orderRunRecords == nil {
		a.orderRunRecords = map[[2]int64]*orderRunPanel{}
	}
	key := [2]int64{task, order.ID}
	panel := a.orderRunRecords[key]
	if panel == nil {
		panel = &orderRunPanel{}
		a.orderRunRecords[key] = panel
	}
	if len(order.Runs) > 0 && panel.observed != order.Runs[len(order.Runs)-1].ID {
		panel.observed = order.Runs[len(order.Runs)-1].ID
		panel.readAt = time.Time{}
	}
	data := panel.data
	refresh := data == nil && !panel.failed
	if data != nil {
		for _, run := range data.Runs {
			refresh = refresh || run.Status == "running"
		}
	}
	if panel.selected != panel.loaded || panel.readAt.IsZero() || refresh && time.Since(panel.readAt) >= orderRunRefresh {
		a.loadOrderRuns(task, order.ID, panel)
	}
	if refresh && a.state != nil {
		c.After(orderRunRefresh)
	}
	if data == nil {
		if a.state != nil && !panel.failed {
			line(locales.TaskOrderRunsLoading())
			return true
		}
		line(locales.TaskOrderRunsLegacy())
		return false
	}
	if panel.failed {
		line(locales.TaskOrderRunsUnavailable())
	}
	if data.Notice != "" {
		line(orderRunNotice(data.Notice))
	}
	for _, run := range data.Runs {
		label := orderRunViewLine(run)
		for _, record := range order.Runs {
			if record.ID == run.ID && (record.ArtifactVersion != "" || record.ArtifactReason != "") {
				version := record.ArtifactVersion
				if record.ArtifactReason != "" {
					version = locales.CommonUnverified()
				}
				label += " · " + version
				break
			}
		}
		chevron := "›"
		if panel.selected == run.ID {
			chevron = "⌄"
		}
		if ui.ButtonBase(c).Label(label).FillWidth().Padding(4, 8).Radius(kit.RadiusControl).Border(1, p.Line).Children(func() {
			ui.Row(c).FillWidth().Children(func() {
				ui.Text(c, chevron+" "+label).FontSize(kit.FontCaption).TextColor(p.Ink2).Pretty()
			})
		}).Clicked() {
			if panel.selected == run.ID {
				panel.selected = 0
			} else {
				panel.selected = run.ID
			}
			a.loadOrderRuns(task, order.ID, panel)
		}
		if run.Notice != "" {
			line(orderRunNotice(run.Notice))
		}
		if panel.selected != run.ID {
			continue
		}
		if panel.loaded != run.ID || data.Timeline == nil {
			if !panel.failed {
				line(locales.TaskOrderRunsLoading())
			}
			continue
		}
		ui.Column(c).FillWidth().Padding(4, 16).Gap(4).Children(func() {
			if run.ExitCode != nil {
				line(locales.TaskOrderRunExit(*run.ExitCode))
			}
			if run.DiagnosticLines != nil {
				line(locales.TaskOrderRunDiagnostics(*run.DiagnosticLines))
			}
			for _, entry := range data.Timeline.Entries {
				label := locales.TaskOrderRunMessage()
				switch entry.Kind {
				case "reply":
					label = locales.TaskOrderRunReply()
				case "command":
					label = locales.TaskOrderRunCommand()
				}
				line(orderRunTime(entry.At) + " · " + label)
				ui.Text(c, entry.Text).FontSize(kit.FontCaption).TextColor(p.Ink).Selectable().Pretty()
			}
		})
	}
	return true
}

func orderRunViewLine(run heyaapi.OrderRunView) string {
	status := locales.CommonUnverified()
	switch run.Status {
	case "running":
		status = locales.TaskOrderStatusRunning()
	case "succeeded":
		status = locales.TaskOrderRunSucceeded()
	case "failed":
		status = locales.TaskOrderRunFailed()
	}
	duration := "—"
	if run.DurationMS != nil {
		duration = (time.Duration(*run.DurationMS) * time.Millisecond).Truncate(time.Second).String()
	}
	return strings.Join([]string{run.Seat, status, orderRunTime(run.StartedAt) + " → " + orderRunTime(run.EndedAt), duration}, " · ")
}

func orderRunTime(ms *int64) string {
	if ms == nil {
		return "—"
	}
	return time.UnixMilli(*ms).Local().Format("01-02 15:04:05")
}

func orderRunNotice(code string) string {
	switch code {
	case "legacy":
		return locales.TaskOrderRunsLegacy()
	case "peer":
		return locales.TaskOrderRunsPeer()
	case "missing":
		return locales.TaskOrderRunsMissing()
	case "session-pending":
		return locales.TaskOrderRunsPending()
	case "summary":
		return locales.TaskOrderRunsSummary()
	default:
		return locales.TaskOrderRunsUnavailable()
	}
}
