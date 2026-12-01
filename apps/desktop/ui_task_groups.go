package main

import (
	"heya/apps/desktop/locales"
	"path/filepath"
	"time"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
)

// The open tasks in two groups under Needs you: Running, what is under way,
// then Done, the rest; a row's place says its state before any word does, as
// Linear groups by status (老板 「我们现在的done其实我没办法一眼看出来；
// running也没法一眼看出来」).

var iconClock = ui.MustParseSVG([]byte(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>`))

// staleAfter is how long a running turn may go without a new step before its
// row says so in danger:  sat 10 hours as Running after its reply was lost.
const staleAfter = 30 * time.Minute

// taskUnderway is a task for the Running group: a turn under way, closing or
// stopping, idle with what it started still running, or waiting for
// another to finish with its directory; a turn that waits on a card is
// under way too, its card in Needs you.
func taskUnderway(task heyaapi.Task) bool {
	switch task.Status {
	case "running", "closing", "stopping":
		return true
	}
	return task.DirWait != nil || taskStillRunning(task)
}

// splitRunning takes the tasks under way out of the open ones, the pinned
// first, each part in the order it came.
func splitRunning(tasks []heyaapi.Task) (running, rest []heyaapi.Task) {
	for _, task := range tasks {
		if columnKnown(task) && task.Column == "running" || !columnKnown(task) && taskUnderway(task) {
			running = append(running, task)
		} else {
			rest = append(rest, task)
		}
	}
	return pinnedFirst(running), rest
}

func splitIncomplete(tasks []heyaapi.Task) (waiting, rest []heyaapi.Task) {
	for _, task := range tasks {
		if columnKnown(task) && task.Column == "waiting" || !columnKnown(task) && task.Incomplete && !task.Decide {
			waiting = append(waiting, task)
		} else {
			rest = append(rest, task)
		}
	}
	return waiting, rest
}

func taskWaitAccent(task heyaapi.Task) bool {
	return !task.Incomplete || task.Decide
}

// taskQuiet is how long a running turn has gone without anything new: since
// its latest step, or since the turn began when no step is known (a restart
// forgets them, turnAt is kept); 0 when it is not running or nothing says.
func taskQuiet(task heyaapi.Task, now time.Time) time.Duration {
	if task.Status != "running" {
		return 0
	}
	last := task.TurnAt
	if task.Step != nil && task.Step.At > last {
		last = task.Step.At
	}
	if last <= 0 {
		return 0
	}
	return max(0, time.Duration(now.UnixMilli()-last)*time.Millisecond)
}

func taskStale(task heyaapi.Task, now time.Time) bool {
	return taskQuiet(task, now) >= staleAfter
}

// taskUnderwayLine is a Running row's line in place of the word: which child
// keeps an idle task under way, the step the turn is on, how long nothing new
// has happened once that is a while, what it left running, or the word for
// closing and stopping.
func taskUnderwayLine(task heyaapi.Task, now time.Time) string {
	switch task.ColumnReason {
	case "accepted":
		return locales.AutopilotAccepted()
	case "autopilot-held":
		return locales.AutopilotDailyHold()
	}
	if task.ColumnReason == "asking" {
		return locales.TaskColumnAsking()
	}
	// Its own turn ended but a child still works: the row says that,
	// not the 做完了 its own status would give.
	if task.ColumnReason == "child" && task.ChildRunning != nil {
		if task.ChildRunning.Column == "waiting" {
			return locales.TaskGroupsChildWaiting(task.ChildRunning.Title)
		}
		if task.ChildRunning.Step != "" {
			return locales.TaskGroupsChildRunningStep(task.ChildRunning.Step, task.ChildRunning.Title)
		}
		return locales.TaskGroupsChildRunning(task.ChildRunning.Title)
	}
	if task.Status != "running" {
		if taskStillRunning(task) {
			return taskBackgroundSummary(task, now)
		}
		return taskStatusWord(task.Status)
	}
	step := ""
	if task.Step != nil {
		step = task.Step.Summary
	}
	if quiet := taskQuiet(task, now); quiet >= staleAfter {
		line := locales.TaskGroupsQuiet(elapsedText(quiet.Milliseconds()))
		if step != "" {
			line += " · " + step
		}
		return line
	}
	if step != "" {
		return step
	}
	return locales.TaskGroupsWorking()
}

// rowLook is how a nav row shows its task in Running and Done: one under way
// says its line in place of the word, in danger once stale; one resting has no
// word, the filled check and the group say it. A report row, one in the accent
// (waiting, failed, unread) and one waiting for its directory (「等目录」,
//) keep their word.
// An errored row in Needs you says why after its word.
type rowLook struct {
	underway, stale, quiet bool
	stuck, childTitle      string
}

func taskLook(task heyaapi.Task, state string, report, accent bool, now time.Time) rowLook {
	underway := !report && !accent && state == "working" && task.DirWait == nil
	look := rowLook{underway: underway, stale: underway && taskStale(task, now), quiet: !report && !accent && state == "done"}
	if report && state == "error" && task.Stuck != "" {
		look.stuck = task.Stuck
	} else if report && task.Column == "you" && task.Activity != nil && task.Activity.Who != nil && task.Activity.Who.ID != task.ID {
		look.childTitle = task.Activity.Who.Title
	} else if report {
		look.stuck = childNeedLine(task) // which child put it here, and why
	}
	return look
}

// taskStillRunningTip is the tooltip of a task idle with what it started still
// running: what does, on a report row; in Running the row's line says it.
func taskStillRunningTip(task heyaapi.Task, report bool) string {
	if report {
		return taskBackgroundSummary(task)
	}
	return ""
}

// taskNavStatus provides the sidebar's status text and glyph state.
func taskNavStatus(task heyaapi.Task, waiting, unread, report bool) (state, label, tip, id string, accent bool) {
	id = taskSel(task.ID)
	if (columnKnown(task) || task.Icon != "") && task.Column != "you" {
		if report {
			id = reportSel(task.ID)
		}
		label, tip = taskRowWord(task)
		state = task.Column
		switch task.Column {
		case "running":
			state = "working"
		case "closed":
			label = taskStatusWord("closed")
		}
		if report {
			label = locales.TasksReport()
		}
		return state, label, tip, id, false
	}
	state, accent = taskTileState(task.Status, waiting, unread)
	if task.DisplayState != "" {
		state = task.DisplayState
		accent = state == "waiting" && taskWaitAccent(task) || state == "error" || state == "done" && task.Status == "idle" && unread && !columnKnown(task)
	}
	if task.Decide && state == "done" {
		state, accent = "waiting", true
	}
	label, tip = taskRowWord(task)
	if state == "error" {
		label = locales.TasksError()
	} else if state == "waiting" {
		label = waitingWord(task)
	} else if task.Status == "idle" && unread && task.DirWait == nil && !columnKnown(task) {
		label = locales.TasksReport()
	} else if task.DirWait == nil && taskStillRunning(task) {
		// The turn ended but what it started runs on: not Done,
		// and the tooltip says what does, on a report row: in Running the row's line does.
		state, label, tip = "working", locales.TasksRunning(), taskStillRunningTip(task, report)
	} else if task.Status == "idle" && state == "done" && len(task.Background) > 0 {
		// Done, with only a server it left up: resting on the row still says so.
		tip = taskBackgroundSummary(task)
	}
	if task.Column == "you" {
		// heya's reason, in a pill on the accent; the tile waits.
		state, label, accent = "waiting", columnWord(task), true
		if report {
			id = reportSel(task.ID)
		}
		if task.DisplayState == "error" {
			state = "error"
		}
		tip = childNeedTip(task)
	} else if report {
		id = reportSel(task.ID)
		switch state {
		case "error":
			label, accent = locales.TasksError(), true
		case "waiting":
			label, accent = waitingWord(task), taskWaitAccent(task)
			if pill := childNeedPill(task); pill != "" { // a child waits on the owner
				label, accent, tip = pill, true, childNeedTip(task)
			}
		case "working":
			// Answered and running again: say so, not a stale New report on
			// the accent.
		case "done":
			// Under 需要你 but only to read: quiet, so the eye goes to what asks.
			label, accent = locales.TasksReport(), !columnKnown(task)
		default:
			label, accent = locales.TasksReport(), true
		}
	}
	return
}

// taskRowLabel is what follows a row's dispatch count: the line of one under
// way, redrawn each minute so the quiet time moves on by itself; nothing for
// one resting; else the word in a pill, in the accent when it asks for you.
func (a *App) taskRowLabel(c *ui.Context, task heyaapi.Task, look rowLook, label string, accent bool) {
	p := kit.Colors(c.Theme().Dark)
	if line := waitingForLine(task, a.now()); task.Column == "waiting" && line != "" {
		planCount(c, task)
		ui.Text(c, line).FontSize(kit.FontCaption).TextColor(p.Ink2).SingleLine().Grow(1)
		return
	}
	if task.Column == "waiting" && task.ColumnReason == "asking" {
		planCount(c, task)
		ui.Text(c, taskUnderwayLine(task, a.now())).FontSize(kit.FontCaption).TextColor(p.Ink2).SingleLine().Grow(1)
		return
	}
	reason := taskWaitWord(task)
	if (columnKnown(task) || task.Icon != "") && task.Column != "you" && task.WaitReason != nil {
		switch task.WaitReason.Kind {
		case "approval", "question", "do":
			reason = ""
		}
	}
	if task.Column != "you" && reason != "" {
		if accent {
			kit.TagText(c, reason, p.Accent, p.AccentSoft, p.AccentLine).Bold()
		} else {
			ui.Text(c, reason).FontSize(kit.FontCaption).TextColor(p.Ink2).SingleLine().Grow(1)
		}
		planCount(c, task)
		return
	}
	// Attention comes first; progress must never push an action off the row.
	if look.underway || look.quiet {
		planCount(c, task)
	}
	switch {
	case look.underway:
		if task.Status == "running" || taskStillRunning(task) {
			c.After(time.Minute)
		}
		ink := p.Ink2
		if look.stale {
			ink = p.Danger
		}
		ui.Text(c, taskUnderwayLine(task, a.now())).FontSize(kit.FontCaption).TextColor(ink).SingleLine().Grow(1)
	case look.quiet:
		if line := waitingForLine(task, a.now()); line != "" {
			ui.Text(c, line).FontSize(kit.FontCaption).TextColor(p.Ink2).SingleLine().Grow(1)
		}
	default:
		line, color, fill := p.Line, p.Ink2, ui.Color{}
		if accent {
			line, color, fill = p.AccentLine, p.Accent, p.AccentSoft
		}
		kit.TagText(c, label, color, fill, line).Bold()
		planCount(c, task)
		if look.stuck != "" {
			ui.Text(c, look.stuck).FontSize(kit.FontCaption).TextColor(p.Ink2).SingleLine().Grow(1).Padding(0, 34, 0, 0)
		}
	}
}

// taskNavTile selects the homepage icon independently of the row text.
func taskNavTile(task heyaapi.Task, state string, report, accent, stale bool) (string, bool, bool) {
	switch task.Icon {
	case "hand":
		return "waiting", true, false
	case "spinner":
		return "working", false, false
	case "clock":
		return "waiting", false, false
	case "check":
		return "done", false, false
	case "closed":
		return "closed", false, false
	}
	switch task.Column {
	case "you":
		return "waiting", true, false
	case "running":
		return "working", false, false
	case "waiting":
		return "waiting", false, false
	case "done":
		return "done", false, false
	case "closed":
		return "closed", false, false
	case "":
		if task.Icon == "" {
			return taskRowTile(task.Status, state, report, accent), accent, stale
		}
	}
	return "unknown", false, false
}

// taskRowTile is the square a task's row draws: a closed or stopped task its
// own mark where it would draw done's check ( 细节普查 第 5 批); one
// whose state says an error or a wait, a report, or one unread shows as such
//.
func taskRowTile(status, state string, report, accent bool) string {
	if (status == "closed" || status == "stopped") && !report && state == "done" && !accent {
		return "closed"
	}
	return state
}

// taskTile is a task row's square in Running and Done: running an outlined
// square with the spinner in full ink, stale the clock in danger, waiting on
// something else the clock in the faint ink (the hand is the owner's turn), done a disc
// in the second ink with the check cut out, as the iPhone's filled check
// (neither green nor black:); the rest as sessions show them.
func (a *App) taskTile(c *ui.Context, state string, accent, stale bool) {
	p := kit.Colors(c.Theme().Dark)
	switch taskTileGlyph(state, accent, stale) {
	case "stale":
		ui.Box(c).Size(32, 32).Radius(kit.RadiusControl).Border(1, p.Danger.Alpha(0.55)).Background(p.Danger.Alpha(0.06)).Unselectable().Children(func() {
			ui.Icon(c, iconClock).FontSize(18).TextColor(p.Danger).Margin(ui.Auto)
		})
	case "working":
		ui.Box(c).Size(32, 32).Radius(kit.RadiusControl).Border(1.5, p.Ink2.Alpha(0.55)).Background(p.Card).Unselectable().Children(func() {
			a.spinner(c).TextColor(p.Ink).Margin(ui.Auto)
		})
	case "elsewhere":
		// Waiting on something else (a child, a schedule, another task's
		// result): the 在等别的 heading's clock, as the iPhone shows it. The hand
		// read as "your turn",
		// so it stays for the owner's turn only, on the accent.
		ui.Box(c).Size(32, 32).Radius(kit.RadiusControl).Border(1, p.Line).Unselectable().Children(func() {
			ui.Icon(c, iconClock).FontSize(18).TextColor(p.Ink3).Margin(ui.Auto)
		})
	case "done":
		ui.Box(c).Size(32, 32).Unselectable().Children(func() {
			ui.Box(c).Size(22, 22).Radius(11).Background(p.Ink2).Margin(ui.Auto).Children(func() {
				ui.Icon(c, kit.IconCheck).FontSize(13).TextColor(p.Card).Margin(ui.Auto)
			})
		})
	case "closed":
		// Closed is not done ( 细节普查 第 5 批: 做完了 and 已关闭 had one
		// check): the 已关闭 heading's square, in an outlined disc, faint.
		ui.Box(c).Size(32, 32).Unselectable().Children(func() {
			ui.Box(c).Size(22, 22).Radius(11).Border(1.5, p.Ink3).Margin(ui.Auto).Children(func() {
				ui.Icon(c, kit.IconStop).FontSize(12).TextColor(p.Ink3).Margin(ui.Auto)
			})
		})
	default:
		a.statusTile(c, state, accent)
	}
}

// taskTileGlyph names which square taskTile draws; "status" is statusTile's,
// where waiting on the accent is the hand.
func taskTileGlyph(state string, accent, stale bool) string {
	switch {
	case stale:
		return "stale"
	case state == "working" && !accent:
		return "working"
	case state == "waiting" && !accent:
		return "elsewhere"
	case state == "done" && !accent:
		return "done"
	case state == "closed":
		return "closed"
	}
	return "status"
}

// taskPlace is where a task runs, the directory and the other Mac, at the end
// of its row's second line, under the time. It sat in the row's bottom corner
// as a watermark and read there
// as a stray word; the
// line is there anyway, so it still takes no room. Faint until the row is
// pointed at or chosen, the directory a little clearer (「目录可以再清晰一点」)
// and the other Mac smaller and fainter still before it
// (「在哪台电脑只需要很小很小更淡的文字」). A line under way grows to it; other
// lines end short, and a spacer takes it to the end.
func taskPlace(c *ui.Context, task heyaapi.Task, near, lineGrows bool) {
	if task.Dir == "" && task.Machine == "" && task.Computer == nil {
		return
	}
	p := kit.Colors(c.Theme().Dark)
	ink, faint := p.Ink3.Alpha(0.75), p.Ink3.Alpha(0.25)
	if near {
		ink, faint = p.Ink2, p.Ink3.Alpha(0.6)
	}
	if !lineGrows {
		ui.Spacer(c)
	}
	ui.Row(c).Gap(4).AlignItems(ui.Baseline).Children(func() {
		// A whole task moved to another computer says so plainly, not faint.
		if task.Computer != nil {
			computerTag(c, task.Computer, kit.FontCaption)
		} else if task.Machine != "" {
			ui.Text(c, machineName(nil, task)).FontSize(kit.FontCaption).LineHeight(1).TextColor(faint).SingleLine() // as the directory beside it
		}
		if task.Dir != "" {
			// One line high, so a row with nothing else on its second line grows no taller than its square.
			ui.Text(c, filepath.Base(task.Dir)).FontSize(kit.FontCaption).LineHeight(1).TextColor(ink).SingleLine().MaxWidth(140)
		}
	})
}

// Incomplete plans have their own waiting group, not Done or Needs you. When it
// heads the column (nothing running) it carries the sort button and the line of
// a failed pin or later, as the first group always does.
func (a *App) incompleteGroup(c *ui.Context, tasks []heyaapi.Task, unread map[int64]bool, first bool) {
	if len(tasks) == 0 {
		return
	}
	var sort func()
	if first {
		sort = func() { a.taskSortButton(c) }
	}
	a.navFoldHeading(c, foldWaiting, iconClock, locales.NavWaiting(), len(tasks), false, sort)
	if first {
		a.markErrorLine(c)
	}
	if a.folded(foldWaiting) {
		return
	}
	navList(c, func() {
		for i, task := range tasks {
			if i > 0 {
				kit.NavRule(c)
			}
			a.taskRowNav(c, task, false, unread[task.ID])
		}
	})
}
