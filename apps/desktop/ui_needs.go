package main

import (
	"fmt"
	"slices"
	"sort"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"

	"github.com/egoist/mygo/ui"
)

// reportTasks are the reports not read, in list order (taskBefore). The open
// one keeps its place after seen is acknowledged (reading it moves no time),
// until the task is closed. A task waiting on a card is represented by that
// card alone. A task whose report asks the owner to decide stays here, read
// or not, until something is said to it.
// An open task whose last turn errored stays here, read or not, until a new turn
// starts: not in Done, which keeps only what is finished (老板在  同意).
// A task waiting on the owner with no card is here as on the iPhone.
// Reports only to read are under New reports.
func (a *App) reportTasks(s appstate.Snapshot) []heyaapi.Task {
	covered := map[int64]bool{}
	for _, card := range openCards(s) {
		if id := cardOn(card, s.Tasks); id != 0 {
			covered[id] = true
		}
	}
	var tasks []heyaapi.Task
	for _, task := range s.Tasks {
		kept := a.needsReport == task.ID && a.sel == taskSel(task.ID) && taskActive(task.Status)
		if !covered[task.ID] && (taskAsks(task) || newReport(task, s.TaskUnread[task.ID] || kept)) {
			tasks = append(tasks, task)
		}
	}
	rank := func(task heyaapi.Task) int {
		switch {
		case taskAsks(task):
			return 0
		}
		return 2
	}
	sort.SliceStable(tasks, func(i, j int) bool {
		if r, s := rank(tasks[i]), rank(tasks[j]); r != s {
			return r < s
		}
		return taskBefore(tasks[i], tasks[j])
	})
	return tasks
}

// newReport is a finished task's report not opened yet, under 需要你 as New
// reports until it is opened (which undoes 's dot in 做完了).
// A task still running keeps its report in 进行中.
func newReport(task heyaapi.Task, unread bool) bool {
	if !unread {
		return false
	}
	return !columnKnown(task) || task.Column == "done" || task.Column == "waiting"
}

// taskAsks is a report row in Needs you: a report to decide on, a task waiting
// on the owner, or one that failed. The other report rows are in New reports.
func taskAsks(task heyaapi.Task) bool {
	if columnKnown(task) {
		return task.Column == "you"
	}
	return task.Decide || task.DisplayState == "waiting" && !task.Incomplete || taskFailed(task)
}

// splitReports separates tasks needing action from unopened reports, preserving order.
func splitReports(tasks []heyaapi.Task) (asks, reports []heyaapi.Task) {
	for _, task := range tasks {
		if taskAsks(task) {
			asks = append(asks, task)
		} else {
			reports = append(reports, task)
		}
	}
	return asks, reports
}

// taskFailed is an open task resting after a turn that errored.
func taskFailed(task heyaapi.Task) bool {
	return task.Status == "idle" && task.DisplayState == "error"
}

// askOrder is Needs you's rows: the cards, the sessions waiting, the tasks that
// ask. Its length is the group's number and the tray's: unread reports
// are in New reports, not counted (老板 「需要我的太多了
// 有压力了」), as the iPhone's badge and heading.
func (a *App) askOrder(s appstate.Snapshot) []string {
	var order []string
	for _, card := range openCards(s) {
		order = append(order, cardSel(card))
	}
	for _, session := range s.OwnerSessions {
		if session.State == "waiting" {
			order = append(order, waitingSessionSel(session.ID))
		}
	}
	asks, _ := splitReports(a.reportTasks(s))
	for _, task := range asks {
		order = append(order, reportSel(task.ID))
	}
	return order
}

// needsOrder is what ⌘J goes through: Needs you, then New reports.
func (a *App) needsOrder(s appstate.Snapshot) []string {
	order := a.askOrder(s)
	_, reports := splitReports(a.reportTasks(s))
	for _, task := range reports {
		order = append(order, reportSel(task.ID))
	}
	return order
}

// needsNav is the arrow keys' stops: Needs you's rows as drawn, then New reports's.
func (a *App) needsNav(s appstate.Snapshot) []string {
	asks, all := a.askOrder(s), a.needsOrder(s)
	return append(slices.Clone(a.visibleNeeds(asks)), all[len(asks):]...)
}

func (a *App) needsAsking(s appstate.Snapshot) int {
	return len(a.askOrder(s))
}

func (a *App) visibleNeeds(order []string) []string {
	// Never hide the selected row, including after a new card arrives ahead of it.
	for i, id := range order {
		if i >= 3 && id == a.navCurrent() {
			a.needsOpen = true
		}
	}
	if !a.needsOpen && len(order) > 3 {
		return order[:3]
	}
	return order
}

func (a *App) nextNeeds(s appstate.Snapshot) {
	order := a.needsOrder(s)
	if len(order) == 0 {
		return
	}
	next := 0
	for i, id := range order {
		if id == a.navCurrent() {
			next = (i + 1) % len(order)
			break
		}
	}
	if slices.Index(a.askOrder(s), order[next]) >= 3 {
		a.needsOpen = true
	}
	a.navChoose(s, order[next])
}

func (a *App) openNextNeeds() {
	a.openMain()
	a.uiUpdate(func() { a.nextNeeds(a.state.Snapshot()) })
}

// needsGroup is 需要你: what asks, then the new reports, each with its dot
// ( 第 1 批: 新回报 is no group of its own). Like the tray, the accent
// counts only what asks; new reports have a quiet separate count.
func (a *App) needsGroup(c *ui.Context, s appstate.Snapshot) {
	order := a.askOrder(s)
	_, reports := splitReports(a.reportTasks(s))
	if len(order) == 0 && len(reports) == 0 {
		return
	}
	var details []string
	if len(reports) > 0 {
		details = append(details, locales.NeedsNewReportCount(len(reports)))
	}
	a.navFoldHeading(c, foldNeeds, kit.IconInbox, locales.NeedsTitle(), len(order), true, nil, details...)
	if a.folded(foldNeeds) {
		return
	}
	visible := a.visibleNeeds(order)
	navList(c, func() {
		labels := sessionLabels(s.OwnerSessions)
		for i, id := range visible {
			if i > 0 {
				kit.NavRule(c)
			}
			for _, card := range openCards(s) {
				if id == cardSel(card) {
					a.cardRowNav(c, card, s)
				}
			}
			for _, session := range s.OwnerSessions {
				if id == waitingSessionSel(session.ID) {
					a.ownerSessionRow(c, session, true, labels)
				}
			}
			for _, task := range a.reportTasks(s) {
				if id == reportSel(task.ID) {
					a.taskNavRow(c, task, false, s.TaskUnread[task.ID], true)
				}
			}
		}
		for i, task := range reports {
			if i > 0 || len(visible) > 0 {
				kit.NavRule(c)
			}
			a.taskNavRow(c, task, false, s.TaskUnread[task.ID], true)
		}
		if len(order) > 3 {
			kit.NavRule(c)
			label := locales.NeedsMore(len(order) - 3)
			if a.needsOpen {
				label = locales.NeedsShowLess()
			}
			if ui.ButtonBase(c).FillWidth().Padding(10, 12).Children(func() {
				ui.Text(c, label).FontSize(kit.FontBody).TextColor(kit.Colors(c.Theme().Dark).Ink2)
			}).Clicked() {
				a.needsOpen = !a.needsOpen
			}
		}
	})
}

func (a *App) needsTrayTitle(s appstate.Snapshot) string {
	if count := a.needsAsking(s); count > 0 {
		return fmt.Sprint(count)
	}
	return ""
}
