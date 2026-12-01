package main

import (
	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"

	"github.com/egoist/mygo/ui"
)

func dispatchesFor(s appstate.Snapshot, owner heyaapi.DispatchOwner) []heyaapi.Dispatch {
	var items []heyaapi.Dispatch
	if s.SeatStatus != nil {
		for _, d := range s.SeatStatus.Dispatches {
			if d.Owner == owner {
				items = append(items, d)
			}
		}
	}
	return items
}

func (a *App) dispatchCount(c *ui.Context, s appstate.Snapshot, owner heyaapi.DispatchOwner) {
	n := 0
	for _, d := range dispatchesFor(s, owner) {
		if d.State == "running" {
			n++
		}
	}
	if n > 0 {
		ui.Text(c, locales.DispatchesCount(n)).FontSize(kit.FontCaption).TextColor(kit.Colors(c.Theme().Dark).Ink2).SingleLine()
	}
}

// dispatchLine shows this conversation's lead and the current dispatch switch.
// Missing data stays explicit rather than implying that dispatch is allowed.
// A task another computer runs exactly  has a selection, not a seat here: name it by its model, the
// same name its model chip shows, instead of the stand-in kind (codex) stored on this Mac. A task with
// neither a seat nor a selection keeps the old Kind fallback.
func dispatchLine(s appstate.Snapshot, owner heyaapi.DispatchOwner, options *heyaapi.TaskOptions) string {
	lead := locales.DispatchesUnknown()
	seat := ""
	selectionLead := ""
	switch owner.Kind {
	case "main":
		if s.MainSeat != nil {
			lead = kit.Fallback(accountName(s.MainSeat.Label), s.MainSeat.Seat) // as the task's, via seatLabel
		}
	case "task":
		for _, task := range s.Tasks {
			if task.ID == owner.Task {
				lead = kit.Fallback(task.Kind, locales.DispatchesUnknown())
				if task.Seat != nil {
					seat = *task.Seat
				}
				if seat == "" && task.Selection != nil {
					selectionLead = selectionName(*task.Selection, options)
				}
			}
		}
		if s.Task != nil && s.Task.Task.ID == owner.Task {
			task := s.Task.Task
			seat = ""
			lead = kit.Fallback(task.Kind, locales.DispatchesUnknown())
			if task.Seat != nil {
				seat = *task.Seat
			}
			if seat == "" && task.Selection != nil {
				selectionLead = selectionName(*task.Selection, options)
			}
		}
	case "session":
		for _, session := range s.OwnerSessions {
			if session.ID == owner.Session {
				lead = kit.Fallback(agentName(session.Agent), locales.DispatchesUnknown())
			}
		}
	}
	if seat != "" {
		lead = seat
		for _, item := range s.Seats {
			if item.Name == seat {
				lead = seatLabel(item)
			}
		}
	} else if selectionLead != "" {
		lead = selectionLead
	}
	dispatch := locales.DispatchesUnknownState()
	if s.SeatStatus != nil {
		dispatch = locales.DispatchesAllowed()
		if s.SeatStatus.Dispatch.Off {
			dispatch = locales.DispatchesDenied()
		}
	}
	// Who answers in words, not the seat ( 细节普查「座位：未知」): unknown, the
	// switch alone.
	line := dispatch
	if lead != locales.DispatchesUnknown() {
		line = locales.DispatchesStatus(lead, dispatch)
	}
	if owner.Kind == "task" {
		if d := latestRunningDispatch(s, owner); d != nil && d.Activity != nil && len(d.Activity.Steps) > 0 {
			line += " · " + d.Activity.Steps[0].Text
		}
	}
	return line
}

// dispatchStatus draws the lead and dispatch switch under the conversation; a task another computer runs
// exactly  has no seat here, so its selection's model names the lead, as on its model chip.
// A friend's Heya has no handoffs to set and one Agent: no such line (老板  细节普查).
func (a *App) dispatchStatus(c *ui.Context, s appstate.Snapshot, owner heyaapi.DispatchOwner) {
	if friendEdition {
		return
	}
	ui.Text(c, dispatchLine(s, owner, a.taskSelection.options)).FontSize(kit.FontCaption).TextColor(kit.Colors(c.Theme().Dark).Ink2).LineHeight(1.35).FillWidth().MaxLines(1)
}
