package main

import (
	"context"
	"pal/apps/mac/locales"
	"slices"
	"sort"

	"github.com/egoist/mygo/ui"

	"pal/apps/mac/internal/palapi"
	"pal/apps/mac/internal/ui/kit"
)

// Pinned tasks stay at the top of Tasks, above the ones that moved since,
// and never fold into Earlier. pal
// keeps the pins, so the iPhone lists the same ones.

// Later is a group under
// Done: the tasks kept for later that run on nothing now, open or closed. pal
// keeps the mark too, and lists them however long ago they closed.

// markTask runs a mark's call off the UI; a failure shows under the heading.
func (a *App) markTask(id int64, what string, call func(context.Context, int64) error) {
	ctx := a.context()
	a.run(func() {
		err := call(ctx, id)
		a.uiUpdate(func() {
			a.markError = ""
			if err != nil {
				a.markError = keepM1Text("pinsMarkFailed", map[string]any{"task": taskNumber(id), "action": what, "error": err.Error()})
			}
		})
	})
}

// splitLater takes the tasks kept for later out of the open and the closed,
// in the list's order. One under way stays in Running until it is done.
func (a *App) splitLater(active, closed []palapi.Task) (later, restActive, restClosed []palapi.Task) {
	restActive, restClosed = active, closed
	if !slices.ContainsFunc(active, laterResting) && !slices.ContainsFunc(closed, laterResting) {
		return nil, active, closed
	}
	restActive, restClosed = nil, nil
	for _, task := range active {
		if laterResting(task) {
			later = append(later, task)
		} else {
			restActive = append(restActive, task)
		}
	}
	for _, task := range closed {
		if laterResting(task) {
			later = append(later, task)
		} else {
			restClosed = append(restClosed, task)
		}
	}
	sort.SliceStable(later, func(i, j int) bool { return a.taskListsBefore(later[i], later[j]) })
	return later, restActive, restClosed
}

func laterResting(task palapi.Task) bool { return task.Later && !taskUnderway(task) }

// markErrorLine is why the last pin or Later did not go, under the Tasks heading where
// it was asked, whatever page is open; a click puts it away.
func (a *App) markErrorLine(c *ui.Context) {
	if a.markError == "" {
		return
	}
	p := kit.Colors(c.Theme().Dark)
	line := ui.ButtonBase(c).Label(locales.PinsDismiss()).FillWidth().Padding(4, 8, 8, 8).Children(func() {
		ui.Text(c, sayM1Text(a.markError)).FontSize(kit.FontBody).TextColor(p.Danger).LineHeight(1.35).Pretty()
	})
	if line.Clicked() {
		a.markError = ""
	}
}

// pinIcon is the small pin after a pinned task's title, before its time.
func pinIcon(c *ui.Context, pinned bool) {
	if pinned {
		ui.Icon(c, kit.IconPin).FontSize(12).TextColor(kit.Colors(c.Theme().Dark).Ink3)
	}
}

// pinnedFirst puts the pinned tasks ahead of the rest, each part keeping
// its order.
func pinnedFirst(tasks []palapi.Task) []palapi.Task {
	var pinned, rest []palapi.Task
	for _, task := range tasks {
		if task.Pinned {
			pinned = append(pinned, task)
		} else {
			rest = append(rest, task)
		}
	}
	if len(pinned) == 0 {
		return tasks
	}
	return append(pinned, rest...)
}
