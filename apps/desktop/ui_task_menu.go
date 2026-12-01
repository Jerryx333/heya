package main

import (
	"cmp"
	"context"
	"os"
	"path/filepath"
	"strings"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"
)

// A task's actions ( 第 2 批, 统一设计「任务页」): the ⋯ at the right of
// its page's head and the right-click on its row in the column give the
// same list (交互形式「右键菜单 = 这一行 ⋯ 菜单的同一份内容」): pin, keep for
// later, copy its number, open its folder in Finder, Terminal when Settings
// shows it, then, under a hairline, close it (⌘⇧W, still asking first; it
// can be opened again, so not red).
type taskAction struct {
	label    string
	key      string // its shortcut, written at the item's end
	disabled bool
	parted   bool // a hairline above it
	run      func(c *ui.Context)
}

// taskActions lists what can be done to task now; header says whether the
// page's head shows them (Terminal and close live there; a row in the column
// has no page open).
func (a *App) taskActions(task heyaapi.Task, queued int) []taskAction {
	var list []taskAction
	open := taskActive(task.Status)
	if open {
		label, pin := locales.PinsPin(), !task.Pinned
		if task.Pinned {
			label = locales.PinsUnpin()
		}
		list = append(list, taskAction{label: label, run: func(*ui.Context) {
			what := keepM1Text("pinsPinFailed", nil)
			if !pin {
				what = keepM1Text("pinsUnpinFailed", nil)
			}
			a.markTask(task.ID, what, func(ctx context.Context, id int64) error { return a.state.PinTask(ctx, id, pin) })
		}})
	}
	label, later := locales.PinsLater(), !task.Later
	if task.Later {
		label = locales.PinsRemoveLater()
	}
	list = append(list, taskAction{label: label, run: func(*ui.Context) {
		what := keepM1Text("pinsLaterFailed", nil)
		if !later {
			what = keepM1Text("pinsRemoveLaterFailed", nil)
		}
		a.markTask(task.ID, what, func(ctx context.Context, id int64) error { return a.state.LaterTask(ctx, id, later) })
	}})
	number := taskNumber(task.ID)
	list = append(list, taskAction{label: locales.TaskMenuCopyNumber(number), run: func(c *ui.Context) { c.WriteClipboard(number) }})
	dir := a.taskLocalDir(task)
	list = append(list, taskAction{label: locales.TaskMenuFinder(), disabled: dir == "", run: func(*ui.Context) { a.revealDir(dir) }})
	if open && task.Kind != "native-api" && a.taskPage.ShowTerminal { // hidden unless Settings shows it
		list = append(list, taskAction{label: locales.TaskHeaderOpenTerminal(), disabled: a.taskTermOpening == task.ID,
			run: func(*ui.Context) { a.openTaskTerminal(task.ID, task.Dir) }})
	}
	if open {
		key := "" // ⌘⇧W closes the task whose page is open, not another row's
		if a.sel == taskSel(task.ID) {
			key = closeTaskKey
		}
		list = append(list, taskAction{label: locales.TaskMenuClose(), key: key, parted: true,
			run: func(*ui.Context) { a.confirmClose(task.ID, queued) }})
	}
	return list
}

// taskLocalDir is the task's whole folder when it is on this Mac:
// the detail's cwd (the list's dir is only its last name), for the task
// whose page is loaded; none for a task on another computer or another Mac,
// nor while heya itself is on another Mac (its local-only pages answer 403).
func (a *App) taskLocalDir(task heyaapi.Task) string {
	s := a.state.Snapshot()
	cwd, machine := task.Cwd, task.Machine
	if s.Task != nil && s.Task.Task.ID == task.ID {
		cwd = cmp.Or(cwd, s.Task.Task.Cwd)
		machine = cmp.Or(machine, s.Task.Task.Machine)
	}
	if machine != "" || listedComputer(s.Tasks, task) != nil {
		return ""
	}
	return dirHere(cwd, !reviewShown(s)) // not before heya said it is on this Mac
}

// dirHere is cwd as a folder on this Mac, "" when it is not one or heya is
// on another Mac or has not yet said it is here (heyaAway).
func dirHere(cwd string, heyaAway bool) string {
	if cwd == "" || heyaAway {
		return ""
	}
	if cwd == "~" || strings.HasPrefix(cwd, "~/") {
		home, err := os.UserHomeDir()
		if err != nil {
			return ""
		}
		cwd = filepath.Join(home, strings.TrimPrefix(cwd, "~"))
	}
	if !filepath.IsAbs(cwd) {
		return ""
	}
	if info, err := os.Stat(cwd); err != nil || !info.IsDir() {
		return ""
	}
	return cwd
}

// revealDir opens a folder in Finder; tests replace it.
func (a *App) revealDir(dir string) {
	if a.reveal != nil {
		a.reveal(dir)
		return
	}
	_ = mygo.Shell.OpenPath(dir)
}

// taskMenu gives a task's row its right-click menu: the same list as its
// page's ⋯. A report row in Needs you has the same menu. It says
// whether the row is pinned.
func (a *App) taskMenu(c *ui.Context, row ui.Element, task heyaapi.Task) bool {
	queued := len(a.state.Snapshot().Queue.Task(task.ID).Items)
	kit.MenuOn(c, row, func(m *kit.Menu) {
		for _, action := range a.taskActions(task, queued) {
			if action.parted {
				m.Separator()
			}
			label := action.label
			if action.key != "" {
				label += "  " + action.key
			}
			if m.Item(label).Disabled(action.disabled).Chosen() {
				action.run(c)
			}
		}
	})
	return taskActive(task.Status) && task.Pinned
}

// taskMenuButton is the ⋯ at the right of a task's page head, its menu the
// same list as the row's right-click.
func (a *App) taskMenuButton(c *ui.Context, task heyaapi.Task, queued int) {
	p := kit.Colors(c.Theme().Dark)
	open := a.agentMenu("task-menu:" + taskNumber(task.ID))
	label := locales.TaskMenuMore()
	chip := kit.InsetRing(ui.ButtonBase(c).Label(label).Tooltip(label).Size(28, 26).Radius(kit.RadiusControl), 2)
	if *open || chip.Hovered() {
		chip.Background(p.Hover)
	}
	chip.Children(func() { ui.Text(c, "⋯").FontSize(kit.FontEmphasis).TextColor(p.Ink2).Margin(ui.Auto) })
	if chip.Clicked() {
		*open = !*open
	}
	kit.ChipMenu(c, chip, open, func() {
		for _, action := range a.taskActions(task, queued) {
			if action.parted {
				ui.Box(c).Height(1).Margin(4, 8).Background(p.Line).Shrink(0)
			}
			if taskActionRow(c, action) {
				*open = false
				action.run(c)
			}
		}
	})
}

// taskActionRow is one item of the ⋯ menu: its words, its shortcut at the end.
func taskActionRow(c *ui.Context, action taskAction) bool {
	p := kit.Colors(c.Theme().Dark)
	row := kit.InsetRing(ui.ButtonBase(c).Label(action.label).FillWidth().Padding(4, 9).Radius(5).Disabled(action.disabled), 4)
	ink := p.Ink
	switch {
	case action.disabled:
		ink = p.Ink3
	case row.Hovered():
		row.Background(p.Hover)
	}
	row.Children(func() {
		ui.Row(c).Grow(1).Gap(16).AlignItems(ui.Center).Children(func() {
			ui.Text(c, action.label).FontSize(kit.FontBody).TextColor(ink).SingleLine().Grow(1)
			if action.key != "" {
				ui.Text(c, action.key).FontSize(kit.FontCaption).TextColor(p.Ink3).SingleLine()
			}
		})
	})
	return row.Clicked() && !action.disabled
}
