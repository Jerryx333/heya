package main

import (
	"strconv"
	"time"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"
)

// The four groups heya works out for each task: 需要你, 进行中,
// 在等别的, 做完了. The app draws what comes (task.Column) and keeps no rules of
// its own. A finished task's report not opened yet lists under 需要你 as New
// reports until opened. A heya
// from before them sends no Column: the app groups as it did (columnKnown).

func columnKnown(task heyaapi.Task) bool { return task.Column != "" }

// columnWord is a task's pill in 等你: why it waits on the owner.
func columnWord(task heyaapi.Task) string {
	if task.Activity != nil && task.Activity.Kind == "you" && task.Activity.Why != "" {
		return task.Activity.Why
	}
	if task.WaitReason != nil && (task.WaitReason.Kind == "auth" || task.WaitReason.Stale) {
		if reason := taskWaitWord(task); reason != "" {
			return reason
		}
	}
	if pill := childNeedPill(task); pill != "" {
		return pill
	}
	switch task.ColumnReason {
	case "accepted":
		return locales.AutopilotAccepted()
	case "autopilot-held":
		return locales.AutopilotDailyHold()
	case "error":
		return locales.TasksError()
	case "undelivered":
		return locales.TaskChildUndelivered()
	case "stuck", "quiet-stuck", "long-command":
		return locales.TaskColumnStuck()
	case "decide":
		if task.Asks {
			return locales.TaskPlanQuestion()
		}
		return locales.TaskColumnDecide()
	case "do":
		return locales.TaskColumnDo()
	case "halfway":
		return locales.TaskColumnHalfway()
	case "card":
		return locales.TaskColumnCard()
	}
	return locales.NeedsTitle()
}

func taskWaitWord(task heyaapi.Task) string {
	if task.WaitReason == nil {
		return ""
	}
	reason := task.WaitReason
	var word string
	switch reason.Kind {
	case "approval":
		word = locales.TaskWaitApproval()
	case "question":
		word = locales.TaskWaitQuestion()
	case "do":
		word = locales.TaskWaitDo()
	case "auth":
		if reason.MachineName == "" {
			return ""
		}
		word = locales.TaskWaitAuth(reason.MachineName)
	case "error":
		word = locales.TasksError()
	case "stuck":
		word = locales.TaskColumnStuck()
	case "external":
		word = locales.TaskWaitExternal()
	}
	if word != "" && reason.Stale {
		return locales.TaskWaitStale(word)
	}
	return word
}

// unreadDot is a task's report not read yet, after the row's title: a dot,
// not a group.
func unreadDot(c *ui.Context, unread bool) {
	if !unread {
		return
	}
	p := kit.Colors(c.Theme().Dark)
	ui.Box(c).Size(7, 7).Radius(4).Background(p.Danger).Label(locales.TaskColumnUnread())
}

// withoutYou leaves out what heya puts in 等你.
func withoutYou(tasks []heyaapi.Task) []heyaapi.Task {
	var kept []heyaapi.Task
	for _, task := range tasks {
		if task.Column != "you" {
			kept = append(kept, task)
		}
	}
	return kept
}

// waitingForLine is a 在等别的 row's line: what it waits for and when it looks
// again, 「明天 20:00 再看 · 看苹果回信」; "" without one.
func waitingForLine(task heyaapi.Task, now time.Time) string {
	w := task.WaitingFor
	switch {
	case w == nil:
		return ""
	case w.After > 0:
		return locales.TaskWaitingAfter(strconv.FormatInt(w.After, 10), w.Title)
	case w.At <= 0:
		return w.Title
	}
	at := time.UnixMilli(w.At)
	when := stampOf(at, "01-02 15:04")
	if sameDay(at, now) {
		when = locales.TaskWaitingToday(clockOf(at))
	} else if sameDay(at, now.AddDate(0, 0, 1)) {
		when = locales.TaskWaitingTomorrow(clockOf(at))
	}
	return locales.TaskWaitingAt(when, w.Title)
}
