package main

import (
	"encoding/json"
	"path/filepath"

	"heya/apps/desktop/internal/credfile"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"

	"github.com/egoist/mygo/ui"
)

// Acknowledgements belong to an incident (key + since), not its wording or model.
// The daemon keeps its fault state and recovery checks; only this Mac's banner hides.
func (a *App) loadAlertAcknowledgements() {
	if a.dismissedAlerts != nil {
		return
	}
	a.dismissedAlerts = map[string]int64{}
	if a.alertDismissFile == "" {
		return
	}
	data, err := credfile.NewBlob(filepath.Dir(a.alertDismissFile), filepath.Base(a.alertDismissFile)).Load()
	if err != nil {
		a.log.Error("load alert acknowledgements", "error", err)
		return
	}
	if len(data) > 0 {
		if err := json.Unmarshal(data, &a.dismissedAlerts); err != nil {
			a.log.Error("decode alert acknowledgements", "error", err)
		}
	}
	if a.dismissedAlerts == nil {
		a.dismissedAlerts = map[string]int64{}
	}
}

func (a *App) acknowledgeAlert(alert heyaapi.Alert) {
	a.loadAlertAcknowledgements()
	next := make(map[string]int64, len(a.dismissedAlerts)+1)
	for key, since := range a.dismissedAlerts {
		next[key] = since
	}
	next[alert.Key] = alert.Since
	if a.alertDismissFile != "" {
		data, err := json.Marshal(next)
		if err == nil {
			err = credfile.NewBlob(filepath.Dir(a.alertDismissFile), filepath.Base(a.alertDismissFile)).Save(data)
		}
		if err != nil {
			a.log.Error("save alert acknowledgement", "error", err)
			return
		}
	}
	a.dismissedAlerts = next
}

func (a *App) alertBars(c *ui.Context, alerts []heyaapi.Alert) {
	if len(alerts) == 0 {
		return
	}
	a.loadAlertAcknowledgements()
	p := kit.Colors(c.Theme().Dark)
	for _, alert := range alerts {
		if since, ok := a.dismissedAlerts[alert.Key]; ok && since == alert.Since {
			continue
		}
		tone := p.Danger
		if alert.Level == "warn" {
			tone = p.Amber
		}
		ui.Row(c).FillWidth().Shrink(0).Padding(8, 16).Gap(12).Background(tone).Children(func() {
			ui.Column(c).Grow(1).Gap(2).Children(func() {
				ui.Text(c, alert.Title).FontSize(kit.FontBody).Bold().TextColor(p.OnAccent).Selectable()
				ui.Text(c, alert.Fix).FontSize(kit.FontCaption).TextColor(p.OnAccent).Selectable()
			})
			if (alert.Key == "claude-auth" || alert.Key == "claude-quota") && kit.OutlineButton(c, locales.HighlightsAcknowledge()).TextColor(p.OnAccent).Border(1, p.OnAccent).Clicked() {
				a.acknowledgeAlert(alert)
			}
		})
	}
}
