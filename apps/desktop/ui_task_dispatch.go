package main

import (
	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"
	"strings"

	"github.com/egoist/mygo/ui"
)

// dispatchSeats are the seats a task can hand a job to: those aiw lists.
func dispatchSeats(snapshot appstate.Snapshot) []heyaapi.Seat {
	switchable := map[string]bool{}
	if snapshot.SeatStatus != nil {
		for _, seat := range snapshot.SeatStatus.Seats {
			switchable[seat.Name] = seat.Switchable
		}
	}
	var seats []heyaapi.Seat
	for _, seat := range snapshot.Seats {
		// Before the status loads: not the lead tools themselves (Claude Code, Claude API direct).
		if snapshot.SeatStatus == nil && seat.Adapter != "claude" && seat.Adapter != "native-api" || switchable[seat.Name] {
			seats = append(seats, seat)
		}
	}
	return seats
}

func seatName(snapshot appstate.Snapshot, name *string) string {
	if name == nil {
		return locales.TaskDispatchNone()
	}
	for _, seat := range snapshot.Seats {
		if seat.Name == *name {
			return seatShortEffort(seat)
		}
	}
	return *name
}

// taskRoles are the jobs a task can hand to seats, as POST /api/tasks names them.
func taskRoles() []struct{ key, label string } {
	return []struct{ key, label string }{{"write", locales.TasksWrite()}, {"review", locales.TasksReview()}, {"draft", locales.TasksDraft()}}
}

func roleOrder(roles heyaapi.SeatRoles, role string) []string {
	switch role {
	case "write":
		return roles.Write
	case "review":
		return roles.Review
	}
	return roles.Draft
}

// dispatchOff is the owner's switch on the seats page: while it is off a
// role the task does not name takes none (heya startTask's dispatchOff).
func dispatchOff(snapshot appstate.Snapshot) bool {
	return snapshot.SeatStatus != nil && snapshot.SeatStatus.Dispatch.Off
}

// defaultRoleSeat is the seat a role takes by default: the first in its
// dispatch order that is not off, or none (always none while dispatch is off).
func defaultRoleSeat(snapshot appstate.Snapshot, role string) *string {
	if dispatchOff(snapshot) {
		return nil
	}
	off := offSeats(snapshot.SeatStatus)
	for _, name := range roleOrder(snapshot.SeatRoles, role) {
		if !off[name] && !aiPaused(snapshot, name) {
			return &name
		}
	}
	return nil
}

// taskAllow is what the new task sends: nil for the dispatch order.
func (a *App) taskAllow(snapshot appstate.Snapshot) *heyaapi.TaskAllow {
	if len(a.newAllow) == 0 {
		return nil
	}
	pick := func(role string) *string {
		if seat, ok := a.newAllow[role]; ok {
			if seat != nil && aiPaused(snapshot, *seat) {
				return nil
			}
			return seat
		}
		return defaultRoleSeat(snapshot, role)
	}
	return &heyaapi.TaskAllow{Write: pick("write"), Review: pick("review"), Draft: pick("draft")}
}

// dispatchChipText sums the choice up: Default, None, or what was changed
// ("Write Codex, no draft"). Default says so while dispatch is off, since it
// then hands nothing out.
func (a *App) dispatchChipText(snapshot appstate.Snapshot) string {
	if len(a.newAllow) == 0 {
		if dispatchOff(snapshot) {
			return locales.TasksDefaultOff()
		}
		return locales.TasksDefault()
	}
	var parts []string
	none := 0
	for _, role := range taskRoles() {
		seat, ok := a.newAllow[role.key]
		switch {
		case !ok:
		case seat == nil:
			none++
			parts = append(parts, locales.TasksSkipRole(role.label))
		default:
			parts = append(parts, locales.TasksRoleSeat(role.label, seatName(snapshot, seat)))
		}
	}
	if none == len(taskRoles()) {
		return locales.TasksNone()
	}
	return strings.Join(parts, locales.CommonListSeparator())
}

// dispatchChip is who the new task may hand jobs to (「经常
// 指定要用哪个座位」): the dispatch order, none, or a seat per job.
func (a *App) dispatchChip(c *ui.Context, snapshot appstate.Snapshot) {
	if !a.dispatchMenu {
		a.dispatchRole = ""
	}
	menuField(c, kit.IconPeople, locales.TasksOptionRoles(), a.dispatchChipText(snapshot), false, &a.dispatchMenu, locales.TasksWho(), func() {
		if a.dispatchRole == "" {
			order := locales.TasksRules()
			if dispatchOff(snapshot) {
				order = locales.TasksOff()
			}
			if menuItem(c, locales.TasksDefault(), order, false, len(a.newAllow) == 0) {
				a.newAllow, a.dispatchMenu = nil, false
			}
			if menuItem(c, locales.TasksNone(), locales.TasksSelf(), false, a.noTaskDispatch()) {
				a.newAllow, a.dispatchMenu = map[string]*string{"write": nil, "review": nil, "draft": nil}, false
			}
			menuRule(c)
			menuHeading(c, locales.TasksSplit())
			for _, role := range taskRoles() {
				seat, ok := a.newAllow[role.key]
				if !ok {
					seat = defaultRoleSeat(snapshot, role.key)
				}
				if menuItem(c, role.label, seatName(snapshot, seat)+" ›", false, ok) {
					a.dispatchRole = role.key
				}
			}
			return
		}
		role := a.dispatchRole
		label := role
		for _, r := range taskRoles() {
			if r.key == role {
				label = r.label
			}
		}
		chosen, set := a.newAllow[role]
		if menuItem(c, "‹ "+label, "", false, false) {
			a.dispatchRole = ""
		}
		menuRule(c)
		pick := func(seat *string, keep bool) {
			allow := map[string]*string{}
			for key, value := range a.newAllow {
				allow[key] = value
			}
			if keep {
				allow[role] = seat
			} else {
				delete(allow, role)
			}
			a.newAllow, a.dispatchRole = allow, ""
			if len(allow) == 0 {
				a.newAllow = nil
			}
		}
		if menuItem(c, locales.TasksDefault(), seatName(snapshot, defaultRoleSeat(snapshot, role)), false, !set) {
			pick(nil, false)
		}
		if menuItem(c, locales.TasksNone(), "", false, set && chosen == nil) {
			pick(nil, true)
		}
		menuRule(c)
		off := offSeats(snapshot.SeatStatus)
		for _, seat := range dispatchSeats(snapshot) {
			if off[seat.Name] || aiPaused(snapshot, seat.Name) {
				menuItemOff(c, seatShortEffort(seat), locales.TasksPaused())
				continue
			}
			if menuItem(c, seatShortEffort(seat), costLabel(seat.Cost), false, set && chosen != nil && *chosen == seat.Name) {
				name := seat.Name
				pick(&name, true)
			}
		}
	})
}

// costLabel is a seat's cost as the menu says it; an unknown one as it comes.
func costLabel(cost string) string {
	switch cost {
	case "paid":
		return locales.TasksCostPaid()
	case "free":
		return locales.TasksCostFree()
	}
	return cost
}
