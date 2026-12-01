package main

import (
	"strconv"

	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/locales"
)

// A task another task started is part of that one while it is open (,
//): it is not in the list, and its parent's board shows it.

// childState is a child's word: why it waits on the owner, or its column. A
// child that asks its parent first  waits in 在等别的, but its word
// still says 在问主任务; other children there say their group's name.
// column=you 时 decide/do/reopened 写 要你定/要你做/重新打开了。
func childState(child heyaapi.TaskChild) string {
	if child.Column == "you" {
		switch child.Reason {
		case "decide":
			return locales.TaskColumnDecide()
		case "do":
			return locales.TaskColumnDo()
		case "reopened":
			return locales.TaskChildReopened()
		}
	}
	switch child.Reason {
	case "card":
		return locales.TaskChildCard()
	case "error":
		return locales.TaskChildError()
	case "undelivered":
		if child.Column == "you" || child.Column == "" {
			return locales.TaskChildUndelivered()
		}
	case "stuck", "quiet-stuck", "long-command":
		return locales.TaskChildStuck()
	case "decide", "do":
		if child.Column == "" || child.Column == "waiting" {
			return locales.TaskChildAsks()
		}
	}
	switch child.Column {
	case "you":
		return locales.TaskChildYou()
	case "running":
		return locales.TaskChildRunning()
	case "waiting":
		return locales.TaskChildWaiting()
	case "closed":
		return locales.TaskChildClosed()
	}
	return locales.TaskChildDone()
}

// A parent in Needs you for its child: the pill says why (出错, 卡住, 等你审批),
// the line after it which child, the tooltip both and the child's title;
// the row is too narrow for a sentence.
func childNeedPill(task heyaapi.Task) string {
	if len(task.ChildNeeds) == 0 {
		return ""
	}
	return childState(task.ChildNeeds[0])
}

func childNeedLine(task heyaapi.Task) string {
	if len(task.ChildNeeds) == 0 {
		return ""
	}
	return "#" + strconv.FormatInt(task.ChildNeeds[0].ID, 10)
}

func childNeedTip(task heyaapi.Task) string {
	if len(task.ChildNeeds) == 0 {
		return ""
	}
	need := task.ChildNeeds[0]
	return locales.TaskChildNeed(int(need.ID), childState(need), need.Title)
}

// childCardTitle is the subtask title a card's line over the box names: from
// the page's children when it lists the subtask, else from the parent's Needs
// you row.
func childCardTitle(children []heyaapi.TaskChild, tasks []heyaapi.Task, parent, child int64) string {
	for _, c := range children {
		if c.ID == child && c.Title != "" {
			return c.Title
		}
	}
	return childNeedTitle(tasks, parent, child)
}

// childCardFrom says which subtask a card in its parent's conversation is
// about: its number and title when one is known.
func childCardFrom(child int64, title string) string {
	if title != "" {
		return locales.TaskChildCardFrom(int(child), title)
	}
	return locales.TaskChildCardFromNumber(int(child))
}

// childToParent turns a child's own page into its parent's with its row open:
// a child has no page of its own, so one opened from elsewhere (a
// notice, Find) shows its parent's. The board stays as the owner left it
//; the child's card waits in the
// conversation, and its lane unfolds if the owner opens the board later.
func (a *App) childToParent(task heyaapi.Task) {
	if task.Parent == 0 || a.sel != taskSel(task.ID) {
		return
	}
	id, parent := task.ID, task.Parent
	a.uiUpdate(func() {
		a.childOpen[id] = true
		a.boardFocusChild[parent] = id
		a.selectTask(parent)
	})
}

// childProgress is a child's plan as its card says it, 4/6; "" without one.
func childProgress(child heyaapi.TaskChild) string {
	if child.Plan == nil || child.Plan.Total <= 0 {
		return ""
	}
	return strconv.Itoa(child.Plan.Done) + "/" + strconv.Itoa(child.Plan.Total)
}

// childDetail is an open child card's lines, in plain words: how far, what now,
// where stuck, on which computer. Never its prompt nor its seat.
func childDetail(child heyaapi.TaskChild) []string {
	var lines []string
	if plan := child.Plan; plan != nil && plan.Total > 0 {
		lines = append(lines, locales.TaskChildPlan(plan.Done, plan.Total))
	}
	if child.Step != "" {
		lines = append(lines, child.Step)
	}
	if child.Stuck != "" {
		lines = append(lines, child.Stuck)
	}
	if child.Machine != "" {
		lines = append(lines, locales.TaskChildOn(child.Machine))
	}
	if len(lines) == 0 {
		lines = append(lines, childState(child))
	}
	return lines
}

// childLabel is a child's number and title, " 修派单…", so the board
// matches the #numbers the parent's reports mention.
func childLabel(child heyaapi.TaskChild) string {
	return "#" + strconv.FormatInt(int64(child.ID), 10) + " " + child.Title
}
