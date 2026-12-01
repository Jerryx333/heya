package main

import (
	"sort"
	"time"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"

	"github.com/egoist/mygo/ui"
)

// latestRunningDispatch prefers a known action over an unknown one, then
// the newest action; without actions, the most recently started dispatch.
func latestRunningDispatch(s appstate.Snapshot, owner heyaapi.DispatchOwner) *heyaapi.Dispatch {
	var latest *heyaapi.Dispatch
	for _, d := range dispatchesFor(s, owner) {
		if d.State != "running" {
			continue
		}
		newer := latest == nil
		if latest != nil {
			switch {
			case d.Activity != nil && latest.Activity == nil:
				newer = true
			case d.Activity == nil && latest.Activity != nil:
				newer = false
			case d.Activity != nil && latest.Activity != nil:
				newer = d.Activity.LastAt > latest.Activity.LastAt || (d.Activity.LastAt == latest.Activity.LastAt && d.StartedAt > latest.StartedAt)
			default:
				newer = d.StartedAt > latest.StartedAt
			}
		}
		if newer {
			copy := d
			latest = &copy
		}
	}
	return latest
}

const childDispatchCardLimit = 3

func runningDispatches(s appstate.Snapshot, owner heyaapi.DispatchOwner) []heyaapi.Dispatch {
	var running []heyaapi.Dispatch
	for _, d := range dispatchesFor(s, owner) {
		if d.State == "running" {
			running = append(running, d)
		}
	}
	sort.SliceStable(running, func(i, j int) bool {
		if running[i].StartedAt != running[j].StartedAt {
			return running[i].StartedAt < running[j].StartedAt
		}
		return running[i].Seat < running[j].Seat
	})
	return running
}

func dispatchActivitySeatRow(s appstate.Snapshot, d heyaapi.Dispatch, alongside bool, now time.Time, p kit.Palette) (string, ui.Color) {
	seat := d.Seat
	if seat != "" {
		for _, item := range s.Seats {
			if item.Name == d.Seat {
				seat = seatModelLabel(item)
				break
			}
		}
	}
	line, quiet := dispatchActivityLine(d, alongside, now)
	ink := p.Ink2
	if quiet {
		ink = p.Ink3
	}
	return locales.DispatchActivitySeatRow(kit.Fallback(seat, locales.DispatchesUnknown()), line), ink
}

func (a *App) childDispatchCardActivity(c *ui.Context, s appstate.Snapshot, child heyaapi.TaskChild, p kit.Palette) {
	running := runningDispatches(s, heyaapi.DispatchOwner{Kind: "task", Task: child.ID})
	if len(running) == 0 {
		return
	}
	c.After(time.Minute)
	now := a.now()
	for _, d := range running[:min(childDispatchCardLimit, len(running))] {
		text, ink := dispatchActivitySeatRow(s, d, child.Step != "", now, p)
		ui.Text(c, text).FontSize(kit.FontCaption).TextColor(ink).FillWidth().SingleLine()
	}
	if more := len(running) - childDispatchCardLimit; more > 0 {
		ui.Text(c, locales.DispatchActivityMoreSeats(more)).FontSize(kit.FontCaption).TextColor(p.Ink2).SingleLine()
	}
}

func dispatchActivityLine(d heyaapi.Dispatch, alongside bool, now time.Time) (string, bool) {
	minutes := max(0, int(now.Sub(time.UnixMilli(d.StartedAt))/time.Minute))
	duration := locales.DispatchActivityStarted()
	if minutes >= 60 {
		duration = locales.DispatchActivityHours(minutes / 60)
	} else if minutes > 0 {
		duration = locales.DispatchActivityMinutes(minutes)
	}
	quiet := false
	if d.Activity != nil {
		idle := int(now.Sub(time.UnixMilli(d.Activity.LastAt)) / time.Minute)
		if idle >= 5 {
			quiet = true
			duration = locales.DispatchActivityQuietMinutes(idle)
			if idle >= 60 {
				duration = locales.DispatchActivityQuietHours(idle / 60)
			}
		}
		if len(d.Activity.Steps) > 0 {
			if alongside {
				return locales.DispatchActivityAlongside(d.Activity.Steps[0].Text, duration), quiet
			}
			return locales.DispatchActivityNow(d.Activity.Steps[0].Text, duration), quiet
		}
	}
	return duration, quiet
}

func dispatchActivitySteps(c *ui.Context, d *heyaapi.Dispatch, now time.Time, p kit.Palette) {
	if d == nil || d.Activity == nil || len(d.Activity.Steps) == 0 {
		return
	}
	ui.Text(c, locales.DispatchActivitySteps()).FontSize(kit.FontCaption).Bold().TextColor(p.Ink2)
	for _, step := range d.Activity.Steps[:min(5, len(d.Activity.Steps))] {
		minutes := max(0, int(now.Sub(time.UnixMilli(step.At))/time.Minute))
		ui.Text(c, locales.DispatchActivityStep(step.Text, minutes)).FontSize(kit.FontCaption).TextColor(p.Ink3).FillWidth()
	}
}

type childDispatchKey struct {
	owner     heyaapi.DispatchOwner
	seat      string
	startedAt int64
}

func dispatchKey(d heyaapi.Dispatch) childDispatchKey {
	return childDispatchKey{d.Owner, d.Seat, d.StartedAt}
}

// Read the current snapshot on each draw so that the displayed steps stay current.
func (a *App) childDispatchActivity(c *ui.Context, s appstate.Snapshot, id int64, p kit.Palette) {
	owner := heyaapi.DispatchOwner{Kind: "task", Task: id}
	running := runningDispatches(s, owner)
	active := make(map[childDispatchKey]bool, len(running))
	for _, d := range running {
		active[dispatchKey(d)] = true
	}
	for key := range a.child.activityOpen {
		if key.owner == owner && !active[key] {
			delete(a.child.activityOpen, key)
		}
	}
	if len(running) == 0 {
		return
	}

	c.After(childRecordEvery)
	now := a.now()
	ui.Column(c).FillWidth().Gap(4).Children(func() {
		for _, d := range running {
			key := dispatchKey(d)
			text, ink := dispatchActivitySeatRow(s, d, false, now, p)
			button := ui.ButtonBase(c).Key(key).Label(text).FillWidth()
			button.Children(func() { ui.Text(c, text).FontSize(kit.FontCaption).TextColor(ink).FillWidth() })
			if button.Clicked() {
				if a.child.activityOpen[key] {
					delete(a.child.activityOpen, key)
				} else {
					if a.child.activityOpen == nil {
						a.child.activityOpen = make(map[childDispatchKey]bool)
					}
					a.child.activityOpen[key] = true
				}
			}
			if a.child.activityOpen[key] {
				dispatchActivitySteps(c, &d, now, p)
			}
		}
	})
}
