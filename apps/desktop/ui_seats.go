package main

import (
	"fmt"
	"heya/apps/desktop/locales"
	"strings"
	"time"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
)

// The Seats tab of Settings:
// aiw's dispatch switch on top, then a switch for each seat aiw dispatches to.

// dispatchSpans are the ways to turn dispatch off: aiw off's default, two
// hours, until turned back on.
func dispatchSpans() []struct{ key, label string } {
	return []struct{ key, label string }{
		{"midnight", locales.SeatsMidnight()}, {"2h", locales.SeatsTwoHours()}, {"forever", locales.SeatsForever()},
	}
}

func offSeats(status *heyaapi.SeatStatusResponse) map[string]bool {
	off := map[string]bool{}
	if status != nil {
		for _, seat := range status.Seats {
			if seat.Disabled {
				off[seat.Name] = true
			}
		}
	}
	return off
}

// untilText is when dispatch comes back on: a clock time today, a date
// later, or until turned on.
func (a *App) untilText(until *int64) string {
	if until == nil {
		return locales.SeatsForever()
	}
	at, now := time.UnixMilli(*until), a.now()
	if at.Hour() == 0 && at.Minute() == 0 && at.Sub(now) > 0 && at.Sub(now) <= 24*time.Hour {
		return locales.SeatsMidnight()
	}
	if y, m, d := at.Date(); y == now.Year() && m == now.Month() && d == now.Day() {
		return locales.SeatsUntilTime(clockOf(at))
	}
	return locales.SeatsUntilDate(at.Format(locales.SeatsDateFormat()))
}

func seatSection(c *ui.Context, title, note string, body func()) {
	p := kit.Colors(c.Theme().Dark)
	ui.Column(c).Gap(8).FillWidth().Children(func() {
		ui.Text(c, title).FontSize(kit.FontBody).Bold().TextColor(p.InkStrong)
		if note != "" {
			ui.Text(c, note).FontSize(kit.FontBody).TextColor(p.Ink2).LineHeight(1.4).Pretty()
		}
		kit.NavGroup(c, body)
	})
}

// quotaAge is "as of 15:08" for a reading over 30 minutes old (heya shows
// one up to a week old when the source is rate-limited,), else "".
func (a *App) quotaAge(at int64) string {
	read, now := time.UnixMilli(at), a.now()
	if at <= 0 || now.Sub(read) <= 30*time.Minute {
		return ""
	}
	y, m, d := read.Date()
	ny, nm, nd := now.Date()
	if y == ny && m == nm && d == nd {
		return locales.SeatsReadTime(clockOf(read))
	}
	return locales.SeatsReadDate(read.Format(locales.SeatsDateFormat()))
}

// quotaText is how much of a window is used and when it resets: "16% used",
// "resets 04:00" (today), "resets tomorrow 03:00", "resets 11月4日 13:36";
// a reset passed since the last read says so.
func (a *App) quotaText(window heyaapi.QuotaWindow) (string, string) {
	used := locales.SeatsUsed(fmt.Sprintf("%.0f", window.Used))
	if window.ResetsAt == nil {
		return used, ""
	}
	at, now := time.UnixMilli(*window.ResetsAt), a.now()
	if !at.After(now) {
		return locales.SeatsReset(), ""
	}
	day := func(t time.Time) time.Time { y, m, d := t.Date(); return time.Date(y, m, d, 0, 0, 0, 0, t.Location()) }
	switch day(at) {
	case day(now):
		return used, locales.SeatsResetTime(clockOf(at))
	case day(now).AddDate(0, 0, 1):
		return used, locales.SeatsResetTomorrow(clockOf(at))
	}
	return used, locales.SeatsResetDate(at.Format(locales.SeatsDateFormat()))
}

// dispatchRows are aiw's dispatch switch: on, or off until when; turning
// it off takes one of the spans.
func (a *App) dispatchRows(c *ui.Context, snapshot appstate.Snapshot) {
	p := kit.Colors(c.Theme().Dark)
	dispatch := snapshot.SeatStatus.Dispatch
	busy := snapshot.SeatSwitching != ""
	{
		on := !dispatch.Off
		ui.Row(c).Padding(12, 14).Gap(12).AlignItems(ui.Center).FillWidth().Children(func() {
			ui.Column(c).Gap(3).Grow(1).Children(func() {
				ui.Text(c, locales.SeatsAllow()).FontSize(kit.FontBody).TextColor(p.Ink)
				line := locales.SeatsAllowNote()
				if dispatch.Off {
					line = locales.SeatsOffNote(a.untilText(dispatch.Until))
				}
				ui.Text(c, line).FontSize(kit.FontBody).TextColor(p.Ink2)
			})
			if snapshot.SeatSwitching == "dispatch" {
				a.spinner(c)
			}
			ui.Switch(c, &on).Disabled(busy).Label(locales.SeatsHandoffSwitch()).OnChange(func() {
				a.switchDispatch(on, "midnight")
			})
		})
		if !dispatch.Off {
			return
		}
		kit.NavRule(c)
		ui.Row(c).Padding(10, 14).Gap(8).AlignItems(ui.Center).Children(func() {
			ui.Text(c, locales.SeatsDuration()).FontSize(kit.FontBody).TextColor(p.Ink2)
			for _, span := range dispatchSpans() {
				chosen := dispatch.Off && spanOf(dispatch.Until) == span.key
				chip := ui.ButtonBase(c).Padding(3, 9).Radius(kit.RadiusControl).Border(1, p.ButtonLine).Disabled(busy)
				color := p.Ink
				if chosen {
					chip.Background(p.AccentSoft).Border(1, p.AccentLine)
					color = p.Accent
				} else if chip.Hovered() {
					chip.Background(p.Card2)
				}
				chip.Children(func() { ui.Text(c, span.label).FontSize(kit.FontBody).TextColor(color) })
				if chip.Clicked() && !chosen {
					a.switchDispatch(false, span.key)
				}
			}
		})
	}
}

// spanOf guesses which span an off switch was set with: forever has no
// end, two hours ends off the hour mark, midnight on it.
func spanOf(until *int64) string {
	if until == nil {
		return "forever"
	}
	if at := time.UnixMilli(*until); at.Hour() == 0 && at.Minute() == 0 && at.Second() == 0 {
		return "midnight"
	}
	return "2h"
}

// switchDispatch: on true turns dispatch back on; otherwise off for span.
func (a *App) switchDispatch(on bool, span string) {
	ctx := a.context()
	a.run(func() { a.state.SwitchDispatch(ctx, !on, span); a.state.RefreshTeam(ctx) })
}

// seatModelOptions are the models a seat's menu lists: heya's list for its
// adapter, with the seat's own model first when the list no longer has it.
func seatModelOptions(models heyaapi.SeatModels, seat heyaapi.Seat) []heyaapi.ModelOption {
	if options, ok := models.Seats[seat.Name]; ok {
		return options
	}
	if seat.Local || seat.Adapter == "aiw" {
		if current := deref(seat.Model); current != "" {
			return []heyaapi.ModelOption{{ID: current, Label: current}}
		}
		return nil
	}
	options, tiers := models.Claude, []string{"low", "medium", "high", "xhigh", "max"}
	if seat.Adapter == "codex" {
		options, tiers = models.Codex, append(tiers, "ultra")
	}
	current := deref(seat.Model)
	for _, option := range options {
		if option.ID == current {
			return options
		}
	}
	if current == "" {
		return options
	}
	own := heyaapi.ModelOption{ID: current, Label: modelName(seat.Model, current), Efforts: tiers}
	return append([]heyaapi.ModelOption{own}, options...)
}

// effortFor keeps the tier when the new model takes it, else the model's
// own default, else its lowest.
func effortFor(option heyaapi.ModelOption, effort string) string {
	for _, tier := range option.Efforts {
		if tier == effort {
			return effort
		}
	}
	if option.DefaultEffort != nil {
		return *option.DefaultEffort
	}
	if len(option.Efforts) > 0 {
		return option.Efforts[0]
	}
	return ""
}

func deref(value *string) string {
	if value == nil {
		return ""
	}
	return *value
}

// seatShort is a seat's short name: its own, or its label before「 · 」.
func seatShort(seat heyaapi.Seat) string {
	if strings.TrimSpace(seat.Short) != "" {
		return seat.Short
	}
	label := seatLabel(seat)
	if before, _, ok := strings.Cut(label, " · "); ok {
		return before
	}
	return label
}

func effortLabel(value string) string {
	return kit.Fallback(map[string]string{"low": locales.SeatsLow(), "medium": locales.SeatsMedium(), "high": locales.SeatsHigh(), "xhigh": locales.SeatsXhigh(), "max": locales.SeatsMax(), "ultra": locales.SeatsUltra()}[value], value)
}
