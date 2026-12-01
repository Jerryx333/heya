package main

import (
	"os"
	"heya/apps/desktop/internal/flavor"
	"heya/apps/desktop/locales"
	"path/filepath"
	"strings"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
)

// The order Running, Done and Closed list in is the owner's to choose (// 「加一个时间的排序选择，作为可选项」): by when a task last
// moved, as it was, or by when it was started, so a row keeps its place when
// its task reports. Needs you and New reports stay by what moved last
// (「这俩还是按照现在的方式」); the pinned still come first in their group.
const (
	taskSortRecent  = ""        // the one that moved last first (taskBefore)
	taskSortCreated = "created" // the one started last first
)

// defaultTaskSortFile is ~/.config/heya/task-sort, next to the theme.
func defaultTaskSortFile() string {
	home, err := os.UserHomeDir()
	if err != nil {
		return ""
	}
	return filepath.Join(home, ".config", flavor.ConfigDir(), "task-sort")
}

// loadTaskSort uses the order chosen last; none, or a word not known, is by
// what moved last.
func (a *App) loadTaskSort() {
	if a.taskSortFile == "" {
		return
	}
	data, err := os.ReadFile(a.taskSortFile)
	if err == nil && strings.TrimSpace(string(data)) == taskSortCreated {
		a.taskSort = taskSortCreated
	}
}

// setTaskSort lists by sort from now on and keeps it for the next start; a
// failed save only means the next start lists by what moved last.
func (a *App) setTaskSort(sort string) {
	if sort == a.taskSort {
		return
	}
	a.taskSort = sort
	a.lastSplit = taskSplit{} // parted in the other order
	if a.taskSortFile == "" {
		return
	}
	if err := os.MkdirAll(filepath.Dir(a.taskSortFile), 0o700); err != nil {
		return
	}
	word := sort
	if word == taskSortRecent {
		word = "recent"
	}
	tmp := a.taskSortFile + ".tmp"
	if err := os.WriteFile(tmp, []byte(word+"\n"), 0o600); err != nil {
		return
	}
	if err := os.Rename(tmp, a.taskSortFile); err != nil {
		_ = os.Remove(tmp)
	}
}

// taskListsBefore is the order of Running, Done and Closed: taskBefore, or by
// start when that is chosen, the number breaking a tie.
func (a *App) taskListsBefore(x, y heyaapi.Task) bool {
	if a.taskSort != taskSortCreated {
		return taskBefore(x, y)
	}
	if x.CreatedAt != y.CreatedAt {
		return x.CreatedAt > y.CreatedAt
	}
	return x.ID > y.ID
}

// taskSortButton is the choice, at the end of the first task group's heading:
// the order's name, quiet, and the two orders under it.
func (a *App) taskSortButton(c *ui.Context) {
	p := kit.Colors(c.Theme().Dark)
	name := locales.TaskSortRecent()
	if a.taskSort == taskSortCreated {
		name = locales.TaskSortCreated()
	}
	button := ui.ButtonBase(c).Label(locales.TaskSortSort()).Padding(1, 6).Radius(5).Tooltip(locales.TaskSortTip())
	if button.Hovered() || a.taskSortMenu {
		button.Background(p.Hover)
	}
	button.Children(func() {
		ui.Row(c).Gap(4).AlignItems(ui.Center).Children(func() {
			ui.Text(c, name).FontSize(kit.FontCaption).TextColor(p.Ink2).SingleLine()
			ui.Text(c, "⌄").FontSize(kit.FontCaption).TextColor(p.Ink3)
		})
	})
	if button.Clicked() {
		a.taskSortMenu = !a.taskSortMenu
	}
	ui.PopoverBase(c, button, &a.taskSortMenu, func(panel ui.Element) {
		panel.Margin(6, 0, 0, 0).Padding(5).Radius(kit.RadiusBox).Background(p.Card).Border(1, p.Line).
			Shadow(0, 8, 24, 0, kit.ShadowColor(p, 0.16)).MinWidth(210)
		ui.Column(c).Children(func() {
			menuHeading(c, locales.TaskSortBy())
			if menuItem(c, locales.TaskSortActivity(), locales.TaskSortLastReport(), false, a.taskSort == taskSortRecent) {
				a.setTaskSort(taskSortRecent)
				a.taskSortMenu = false
			}
			if menuItem(c, locales.TaskSortDate(), locales.TaskSortNewest(), false, a.taskSort == taskSortCreated) {
				a.setTaskSort(taskSortCreated)
				a.taskSortMenu = false
			}
		})
	})
}
