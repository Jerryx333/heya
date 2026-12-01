package main

import (
	"fmt"
	"heya/apps/desktop/locales"
	"strings"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
)

// taskMetaLine is the line under a task's title: its state, number and age,
// then the session's context now, red past contextRedAbove (:
// 老板 read the total there as the context, 「会话刚开就 50k，然后马上就上快两百了」),
// which opens what the task spent (老板在  定「按单统计花费」): the
// total and how long it ran, then the parts by seat and model.
func (a *App) taskMetaLine(c *ui.Context, meta string, usage *heyaapi.TaskUsage) {
	p := kit.Colors(c.Theme().Dark)
	ui.Row(c).Gap(6).AlignItems(ui.Center).Children(func() {
		ui.Text(c, meta).FontSize(kit.FontBody).TextColor(p.Ink2).Selectable()
		if usage == nil {
			return
		}
		text, over := usageContext(*usage)
		if text == "" {
			// Before the session's first call, or where it cannot be read: the total, said to be one.
			text = usageSummary(*usage)
		}
		color := p.Ink2
		if over {
			color = p.Danger
		}
		button := ui.ButtonBase(c).Padding(1, 4).Radius(5).Tooltip(locales.TaskUsageTip())
		if button.Hovered() {
			button.Background(p.Hover)
		}
		button.Children(func() {
			ui.Row(c).Gap(4).AlignItems(ui.Baseline).Children(func() {
				ui.Text(c, "·").FontSize(kit.FontBody).TextColor(p.Ink2).SingleLine()
				ui.Text(c, text).FontSize(kit.FontBody).TextColor(color).SingleLine()
			})
		})
		if button.Clicked() {
			a.taskUsageOpen = !a.taskUsageOpen
		}
		ui.PopoverBase(c, button, &a.taskUsageOpen, func(panel ui.Element) {
			panel.Margin(6, 0, 0, 0).Padding(10, 12).Radius(kit.RadiusBox).Background(p.Card).Border(1, p.Line).
				Shadow(0, 8, 24, 0, kit.ShadowColor(p, 0.16)).MinWidth(320)
			usageParts(c, p, *usage)
		})
	})
}

// usageParts lists each group: where, seat and model, then its tokens and time.
func usageParts(c *ui.Context, p kit.Palette, usage heyaapi.TaskUsage) {
	ui.Column(c).Gap(10).Children(func() {
		if text, over := usageContext(usage); text != "" {
			color := p.Ink
			if over {
				color = p.Danger
			}
			ui.Text(c, locales.TaskUsageSession(text)).FontSize(kit.FontBody).TextColor(color).SingleLine()
		}
		ui.Text(c, usageSummary(usage)).FontSize(kit.FontBody).FontWeight(600).TextColor(p.Ink).SingleLine()
		if cost := usageCost(usage); cost != "" {
			ui.Text(c, cost).FontSize(kit.FontBody).TextColor(p.Ink).SingleLine()
		}
		ui.Text(c, locales.TaskUsageBy()).FontSize(kit.FontCaption).TextColor(p.Ink3)
		for _, part := range usage.Parts {
			ui.Column(c).Gap(2).Children(func() {
				ui.Row(c).Gap(10).AlignItems(ui.Baseline).Children(func() {
					ui.Text(c, usagePartName(part)).FontSize(kit.FontBody).TextColor(p.Ink).SingleLine().Grow(1)
					ui.Text(c, usagePartTotal(part)).FontSize(kit.FontBody).TextColor(p.Ink).SingleLine()
				})
				ui.Text(c, usagePartDetail(part)).FontSize(kit.FontCaption).TextColor(p.Ink2).SingleLine()
			})
		}
		if note := usageFootnote(usage); note != "" {
			ui.Text(c, note).FontSize(kit.FontCaption).TextColor(p.Ink3).MaxWidth(360)
		}
	})
}

// usageSummary is the total: "3.2M tokens in all · 1h 05m", with what could not be read.
func usageSummary(usage heyaapi.TaskUsage) string {
	text := locales.TaskUsageTokensUnknown()
	if usage.Tokens != nil {
		text = locales.TaskUsageTotal(tokenCount(*usage.Tokens))
	}
	if usage.ActiveMs > 0 {
		text += " · " + spentTime(usage.ActiveMs)
	}
	if usage.Unknown > 0 && usage.Tokens != nil {
		text += locales.TaskUsageUnknownRuns(usage.Unknown)
	}
	return text
}

// contextRedAbove: a context past this many tokens shows in red (老板在  定、 改成 30 万（「25w吧」，「改成超过30w吧」）),
// whatever the model.
const contextRedAbove = 300_000

// usageContext is "context 272K", the session's as of its latest call, and
// whether it is past contextRedAbove; "" before that call.
func usageContext(usage heyaapi.TaskUsage) (string, bool) {
	if usage.Context == nil || *usage.Context <= 0 {
		return "", false
	}
	return locales.TaskUsageContext(tokenCount(*usage.Context)), *usage.Context > contextRedAbove
}

func usagePartName(part heyaapi.UsagePart) string {
	where := locales.TaskUsageTask()
	if part.Kind == "dispatch" {
		where = locales.TaskUsageDispatch()
	}
	seat := locales.TaskUsageDefault()
	if part.Seat != nil && *part.Seat != "" {
		seat = *part.Seat
	}
	name := where + " · " + seat
	if part.Model != nil && *part.Model != "" {
		name += " · " + modelName(part.Model, seat)
	}
	if part.Runs > 1 {
		if part.Kind == "dispatch" {
			name = locales.TaskUsageRuns(name, part.Runs)
		} else {
			name = locales.TaskUsageSessions(name, part.Runs)
		}
	}
	return name
}

func usagePartTotal(part heyaapi.UsagePart) string {
	text := locales.TaskUsageUnknown()
	if part.Tokens != nil {
		text = tokenCount(*part.Tokens)
	}
	if part.ActiveMs != nil && *part.ActiveMs > 0 {
		text += " · " + spentTime(*part.ActiveMs)
	}
	if part.CostUsd != nil {
		text += " · " + usd(*part.CostUsd)
	}
	return text
}

// usageCost is "≈ $12.34 at API list price": what the
// tokens would cost on the providers' APIs, not what was paid; "" with
// nothing priced.
func usageCost(usage heyaapi.TaskUsage) string {
	if usage.CostUsd == nil {
		return ""
	}
	text := locales.TaskUsagePrice(usd(*usage.CostUsd))
	if usage.Unpriced > 0 {
		text += locales.TaskUsageUnpriced(tokenCount(usage.Unpriced))
	}
	return text
}

// usd writes $0.42, $12.34, $1,234; under a cent "<$0.01".
func usd(v float64) string {
	switch {
	case v <= 0:
		return "$0"
	case v < 0.01:
		return "<$0.01"
	case v < 1000:
		return fmt.Sprintf("$%.2f", v)
	}
	n := int64(v + 0.5)
	return fmt.Sprintf("$%d,%03d", n/1000, n%1000)
}

func usagePartDetail(part heyaapi.UsagePart) string {
	if part.Tokens == nil {
		return locales.TaskUsageNotRecorded()
	}
	text := locales.TaskUsageDetail(tokenCount(part.Input), tokenCount(part.Output), tokenCount(part.CacheRead), tokenCount(part.CacheWrite))
	if part.Unknown > 0 {
		text += locales.TaskUsageUnknownRuns(part.Unknown)
	}
	return text
}

// usageFootnote explains "unknown" and, with a price, what it is;
// dropped the note on how the total adds up.
func usageFootnote(usage heyaapi.TaskUsage) string {
	var notes []string
	if usage.Unknown > 0 {
		notes = append(notes, locales.TaskUsageUnknownNote())
	}
	if usage.CostUsd != nil {
		note := locales.TaskUsagePriceNote()
		for _, part := range usage.Parts {
			if part.CostFrom != nil && *part.CostFrom == "seat" {
				note += locales.TaskUsageDefaultPrice()
				break
			}
		}
		notes = append(notes, note)
	}
	return strings.Join(notes, " ")
}

// tokenCount writes 980, 12.3K, 3.2M.
func tokenCount(n int64) string {
	switch {
	case n >= 10_000_000:
		return fmt.Sprintf("%dM", (n+500_000)/1_000_000)
	case n >= 1_000_000:
		return fmt.Sprintf("%.1fM", float64(n)/1e6)
	case n >= 10_000:
		return fmt.Sprintf("%dK", (n+500)/1000)
	case n >= 1000:
		return fmt.Sprintf("%.1fK", float64(n)/1e3)
	}
	return fmt.Sprintf("%d", n)
}

// spentTime writes 35s, 42m, 1h 05m.
func spentTime(ms int64) string {
	s := ms / 1000
	switch {
	case s < 60:
		return locales.TaskUsageSeconds(int(s))
	case s < 3600:
		return locales.TaskUsageMinutes(int(s / 60))
	}
	return locales.TaskUsageHours(int(s/3600), fmt.Sprintf("%02d", s%3600/60))
}
