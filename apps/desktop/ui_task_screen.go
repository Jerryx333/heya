package main

import (
	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"
)

// screenButton is the button under a notice that the task's session stopped on a screen
// at start: Codex's sign-in
// (Sign in) or any other (Take a look). Either opens the task's terminal, whatever
// Settings says of the header's Open in Terminal: what is left there is for a person. Only
// under the task's latest report while it is open, the one still standing.
func (a *App) screenButton(c *ui.Context, id int64, entry heyaapi.TaskTimelineEntry) {
	if entry.Screen != "login" && entry.Screen != "look" {
		return
	}
	detail := a.state.Snapshot().Task
	if detail == nil || detail.Task.ID != id || !taskActive(detail.Task.Status) || detail.Task.Kind == "native-api" || !latestReport(detail.Timeline, entry) {
		return
	}
	label, hint := locales.TaskScreenLook(), locales.TaskScreenLookHint()
	if entry.Screen == "login" {
		label, hint = locales.TaskScreenLogin(), locales.TaskScreenLoginHint()
	}
	ui.Row(c).Gap(8).AlignItems(ui.Center).Padding(2, 0, 0, 0).Children(func() {
		if kit.PrimaryButton(c, label).Disabled(a.taskTermOpening == id).Tooltip(hint).Clicked() {
			a.openTaskTerminal(id, detail.Task.Dir)
		}
	})
	// Why it did not open is said under the title (taskHeaderNotes).
}

// latestReport is whether entry is the last report in timeline.
func latestReport(timeline []heyaapi.TaskTimelineEntry, entry heyaapi.TaskTimelineEntry) bool {
	for i := len(timeline) - 1; i >= 0; i-- {
		if timeline[i].Kind == "report" {
			return timeline[i].Ref == entry.Ref && timeline[i].At == entry.At
		}
	}
	return false
}
