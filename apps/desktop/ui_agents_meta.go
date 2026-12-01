package main

import (
	"fmt"
	"math"
	"time"

	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"

	"github.com/egoist/mygo/ui"
)

func agentBadge(c *ui.Context, text string, ink, ground ui.Color) {
	kit.TagText(c, text, ink, ground, ui.Color{})
}

// Merge only direct, server-resolved aliases whose target is present.
func agentVisibleModels(models []heyaapi.AgentModel) []heyaapi.AgentModel {
	var out []heyaapi.AgentModel
	for _, model := range models {
		resolved := false
		if model.AliasOf != "" {
			for _, target := range models {
				if target.ID == model.AliasOf && target.AliasOf == "" && target.ID != model.ID && target.On == model.On {
					resolved = true
					break
				}
			}
		}
		if !resolved {
			out = append(out, model)
		}
	}
	return out
}

func (a *App) agentQuota(c *ui.Context, quota heyaapi.QuotaWindow, readAt int64) {
	p := kit.Colors(c.Theme().Dark)
	used, reset := a.quotaText(quota)
	if quota.ResetsAt != nil && time.UnixMilli(*quota.ResetsAt).After(a.now()) {
		reset = quotaResetLabel(*quota.ResetsAt)
	}
	if quota.ResetsAt == nil || time.UnixMilli(*quota.ResetsAt).After(a.now()) {
		switch quota.Window {
		case "week":
			used = locales.AgentsWeekUsed(fmt.Sprintf("%.0f", quota.Used))
		case "5h":
			used = locales.AgentsFiveHoursUsed(fmt.Sprintf("%.0f", quota.Used))
		}
	}
	ui.Row(c).Gap(8).AlignItems(ui.Center).FillWidth().Children(func() {
		ui.Text(c, used).FontSize(kit.FontCaption).TextColor(p.Ink2)
		width := float32(math.Max(0, math.Min(100, quota.Used)) * 0.7)
		ui.Row(c).Width(70).Height(5).Radius(3).Background(p.Card2).Children(func() {
			if width > 0 {
				ui.Box(c).Width(width).Height(5).Background(p.Accent)
			}
		})
		if reset != "" {
			ui.Text(c, reset).FontSize(kit.FontCaption).TextColor(p.Ink2)
		}
		if age := a.quotaAge(readAt); age != "" {
			ui.Text(c, age).FontSize(kit.FontCaption).TextColor(p.Ink3)
		}
	})
}

// Only aliases hidden under this row share its switch, usage and seat lookup.
func agentRowModelID(models []heyaapi.AgentModel, id string) string {
	for _, model := range models {
		if model.ID == id && model.AliasOf != "" {
			for _, target := range models {
				if target.ID == model.AliasOf && target.AliasOf == "" && target.ID != id && target.On == model.On {
					return target.ID
				}
			}
		}
	}
	return id
}

func agentRowPauses(account heyaapi.AgentAccount, model heyaapi.AgentModel, base heyaapi.AgentPick, on bool) []heyaapi.AgentPause {
	pauses := agentModelPauses(model, base, on)
	for _, alias := range account.Models {
		if alias.ID != model.ID && agentRowModelID(account.Models, alias.ID) == model.ID {
			pick := base
			pick.Model = alias.ID
			pauses = append(pauses, agentModelPauses(alias, pick, on)...)
		}
	}
	return pauses
}

func (a *App) agentAgyQuota(c *ui.Context, account string) {
	p := kit.Colors(c.Theme().Dark)
	for _, usage := range a.aiUsage.Accounts() {
		if usage.Kind != "agy" || usage.Account != account {
			continue
		}
		for _, row := range []struct {
			label  string
			window string
			ids    []string
		}{
			{locales.AgentsAgyWeekly(), "weekly", []string{"gemini-weekly", "3p-weekly"}},
			{locales.AgentsAgyFiveHours(), "5h", []string{"3p-5h"}},
		} {
			var values []string
			for _, id := range row.ids {
				for _, bucket := range usage.AgyBuckets {
					if bucket.ID != id || bucket.Window != row.window || bucket.Remaining == nil || *bucket.Remaining < 0 || *bucket.Remaining > 1 {
						continue
					}
					model := "Claude / GPT-OSS"
					if id == "gemini-weekly" {
						model = "Gemini"
					}
					text := locales.AgentsAgyRemaining(model, fmt.Sprintf("%.0f", *bucket.Remaining*100))
					if bucket.ResetAt != nil {
						text += " · " + quotaResetLabel(*bucket.ResetAt)
					}
					values = append(values, text)
				}
			}
			if len(values) != 0 {
				ui.Row(c).FillWidth().Gap(10).Wrap().Children(func() {
					ui.Text(c, row.label).FontSize(kit.FontCaption).Bold().TextColor(p.Ink)
					for _, text := range values {
						ui.Text(c, text).FontSize(kit.FontCaption).TextColor(p.Ink2)
					}
				})
			}
		}
	}
}
