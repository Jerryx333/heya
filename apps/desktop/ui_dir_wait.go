package main

import (
	"heya/apps/desktop/internal/heyaapi"

	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"

	"github.com/egoist/mygo/ui"
)

// One task changes a directory at a time: a task whose next
// turn would start in a work tree another task (or an aiw dispatch) is
// changing waits, and says so: 「等目录」 on its row, a chip in its detail
// naming whom it waits for, with 放行 to let it start anyway.
func dirWaitWord() string { return locales.DirWaitWaiting() }

// taskRowWord is a task row's status word and its tooltip.
func taskRowWord(task heyaapi.Task) (string, string) {
	if task.DirWait != nil {
		return dirWaitWord(), dirWaitTip(*task.DirWait)
	}
	switch task.Column { // heya's group, when it sends one
	case "you":
		return locales.NeedsTitle(), ""
	case "running":
		return locales.NavRunning(), ""
	case "waiting":
		return locales.NavWaiting(), ""
	case "done":
		return locales.NavDone(), ""
	}
	if task.DisplayState == "waiting" {
		return locales.NavWaiting(), ""
	}
	return taskStatusWord(task.Status), ""
}

// dirWaitWho is whom the task waits for, short.
func dirWaitWho(wait heyaapi.TaskDirWait) string {
	if wait.Holder.Kind == "aiw" {
		return "aiw " + wait.Holder.Seat
	}
	return taskNumber(wait.Holder.Task)
}

func dirWaitTip(wait heyaapi.TaskDirWait) string {
	who := taskNumber(wait.Holder.Task) + " " + wait.Holder.Title
	switch {
	case wait.Holder.Kind == "aiw":
		who = locales.DirWaitDispatch(wait.Holder.Seat)
	case wait.Holder.Queued:
		who = locales.DirWaitQueued(who)
	case wait.Holder.Background:
		who = locales.DirWaitBackground(who)
	}
	return locales.DirWaitTip(who, shortPath(wait.Dir))
}

// taskDirWaitChip shows whom an open task waits for; its menu lets it go ahead.
func (a *App) taskDirWaitChip(c *ui.Context, task heyaapi.Task) {
	if task.DirWait == nil || (task.Status != "running" && task.Status != "idle") {
		return
	}
	wait := *task.DirWait
	menuChip(c, kit.IconHand, locales.DirWaitChip(dirWaitWho(wait)), &a.taskDirWaitMenu, dirWaitTip(wait), func() {
		menuHeading(c, dirWaitTip(wait))
		if menuItem(c, locales.DirWaitStartNow(), locales.DirWaitConcurrentNote(), false, false) {
			a.taskDirWaitMenu = false
			ctx, id := a.context(), task.ID
			a.run(func() { _ = a.state.GoTask(ctx, id) })
		}
	})
}
