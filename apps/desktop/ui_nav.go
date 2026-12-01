package main

import (
	"fmt"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"
)

// The left column only chooses what the right one shows: the new task form,
// 要事, one task, a session, or a review page; the main chat (完整记录) opens
// from the fixed lower-left footer or Settings. A card in Needs you chooses
// the task or the 要事 page it belongs to, and is answered there.
const (
	selNew  = "new"
	selChat = "chat"
)

func reportSel(id int64) string { return "report:" + strconv.FormatInt(id, 10) }

func taskSel(id int64) string { return "task:" + strconv.FormatInt(id, 10) }

func cardSel(card appstate.Card) string { return "card:" + card.Key() }

// selectedTask is the task the right column shows, 0 for none.
func (a *App) selectedTask() int64 {
	id, ok := strings.CutPrefix(a.sel, "task:")
	if !ok {
		return 0
	}
	n, _ := strconv.ParseInt(id, 10, 64)
	return n
}

// cardTask is the task a card belongs to, 0 for the main chat. Approvals
// say; a question only when it is Heya's own about a task (the server names it).
func cardTask(card appstate.Card) int64 {
	if card.Approval != nil && card.Approval.Task != nil {
		return *card.Approval.Task
	}
	// A question is Heya's own about a task (a stopped task's card,  ⑥): the server names the task.
	if card.Target == "question" && card.Task != nil {
		return *card.Task
	}
	return 0
}

// showChatEvent opens the main chat at one of its messages and rings it for
// a moment, as a card opened from Needs you is (: the owner's words a
// task's heya note came from).
func (a *App) showChatEvent(id int64) {
	a.selectChat()
	a.focusEventID = id
	a.focusUntil = a.now().Add(2 * time.Second)
	a.scrollCard = id
}

// navOrder is the rows top to bottom, for Up and Down.
func (a *App) navOrder(snapshot appstate.Snapshot) []string {
	order := []string{selNew, selHighlights} // 今天 and 成果 are 要事's parts
	order = append(order, a.appSels(true)...)
	if !a.folded(foldNeeds) {
		order = append(order, a.needsNav(snapshot)...)
	}
	reports := map[int64]bool{}
	for _, task := range a.reportTasks(snapshot) {
		reports[task.ID] = true
	}
	if a.sessionsShown && !a.sessionsClosed {
		shown, earlier := a.splitSessions(snapshot.OwnerSessions)
		if a.earlierOpen {
			shown = append(shown, earlier...)
		}
		for _, session := range shown {
			if session.State != "waiting" {
				order = append(order, sessionSel(session.ID))
			}
		}
	}
	active, closed := a.splitTasks(snapshot.Tasks)
	later, active, closed := a.splitLater(active, closed)
	running, resting := splitRunning(active)
	incomplete, resting := splitIncomplete(resting)
	shownDone, earlierTasks := a.splitEarlierTasks(snapshot, resting)
	if a.tasksEarlierOpen {
		shownDone = append(shownDone, earlierTasks...)
	}
	// Only the open groups' rows, in the column's order ( 第 1 批).
	var shownTasks []heyaapi.Task
	for _, group := range []struct {
		key   string
		tasks []heyaapi.Task
	}{{foldRunning, running}, {foldDone, shownDone}, {foldLater, later}, {foldWaiting, incomplete}} { // 稍后 above 在等别的
		if !a.folded(group.key) {
			shownTasks = append(shownTasks, group.tasks...)
		}
	}
	for _, task := range shownTasks {
		if !reports[task.ID] {
			order = append(order, taskSel(task.ID))
		}
	}
	if !a.folded(foldClosed) {
		for _, task := range closed {
			if !reports[task.ID] {
				order = append(order, taskSel(task.ID))
			}
		}
	}
	order = append(order, a.appSels(false)...)
	return order
}

// navCurrent is the row chosen now: a card's own row while it is.
func (a *App) navCurrent() string {
	card := a.liveCard()
	if card == "" {
		for _, task := range a.reportTasks(a.state.Snapshot()) {
			if a.sel == taskSel(task.ID) {
				return reportSel(task.ID)
			}
		}
	}
	if strings.HasPrefix(a.sel, "session:") {
		for _, session := range a.state.Snapshot().OwnerSessions {
			if sessionSel(session.ID) == a.sel && session.State == "waiting" {
				return waitingSessionSel(session.ID)
			}
		}
	}
	if card != "" {
		return "card:" + card
	}
	if highlightsPart(a.sel) >= 0 {
		return selHighlights // 今天 and 成果 are 要事's parts: its row is chosen
	}
	return a.sel
}

// liveCard is selCard while its row is still in Needs you. Once the card is
// answered (「按建议做」) its row leaves, and the task or chat it opened is
// the row chosen again; before, nothing in the column was.
func (a *App) liveCard() string {
	if a.selCard != "" {
		for _, card := range openCards(a.state.Snapshot()) {
			if card.Key() == a.selCard {
				return a.selCard
			}
		}
	}
	return ""
}

func (a *App) navMove(snapshot appstate.Snapshot, step int) {
	order := a.navOrder(snapshot)
	if len(order) == 0 {
		return
	}
	at := slices.Index(order, a.navCurrent())
	if at < 0 {
		at = a.navNearest(snapshot, order, step)
	} else {
		at += step
	}
	at = max(0, min(len(order)-1, at))
	a.navChoose(snapshot, order[at])
}

func (a *App) navChoose(snapshot appstate.Snapshot, id string) {
	switch {
	case id == selNew:
		a.selectNew()
	case id == selToday:
		a.selectToday()
	case id == selHighlights:
		a.selectHighlights()
	case strings.HasPrefix(id, "card:"):
		for _, card := range openCards(snapshot) {
			if cardSel(card) == id {
				a.selectCard(card)
				return
			}
		}
	case strings.HasPrefix(id, "session:") || strings.HasPrefix(id, "waiting-session:"):
		for _, session := range snapshot.OwnerSessions {
			if id == sessionSel(session.ID) || id == waitingSessionSel(session.ID) {
				a.selectOwnerSession(session)
				return
			}
		}
	case strings.HasPrefix(id, "report:"):
		n, _ := strconv.ParseInt(strings.TrimPrefix(id, "report:"), 10, 64)
		a.selectTask(n)
	case strings.HasPrefix(id, "task:"):
		n, _ := strconv.ParseInt(strings.TrimPrefix(id, "task:"), 10, 64)
		a.selectTask(n)
	case strings.HasPrefix(id, "review:"):
		a.selectReview(id)
	case strings.HasPrefix(id, selAppPrefix):
		a.selectApp(strings.TrimPrefix(id, selAppPrefix))
	}
}

// openCards are the cards still waiting, in the order heya asked.
func openCards(snapshot appstate.Snapshot) []appstate.Card {
	var cards []appstate.Card
	for _, card := range snapshot.Pending {
		if card.Open() && !card.Answered {
			cards = append(cards, card)
		}
	}
	return cards
}

// splitTasks are the tasks still going, then the ended ones, each in the
// order chosen (taskListsBefore, ui_task_sort.go). A frame asks twice, and the state hands the same list
// until a new one comes, so the last answer is kept: copying and sorting every
// task was a quarter of all Heya allocated while the owner moved about.
// Its slices are full, so an append copies rather than writes into the kept.
func (a *App) splitTasks(tasks []heyaapi.Task) (active, closed []heyaapi.Task) {
	last := &a.lastSplit
	if len(tasks) > 0 && len(tasks) == len(last.of) && &tasks[0] == &last.of[0] {
		return last.active, last.closed
	}
	sorted := append([]heyaapi.Task(nil), tasks...)
	sort.Slice(sorted, func(i, j int) bool { return a.taskListsBefore(sorted[i], sorted[j]) })
	for _, task := range sorted {
		if columnKnown(task) && task.Column != "closed" || !columnKnown(task) && taskActive(task.Status) {
			active = append(active, task)
		} else {
			closed = append(closed, task)
		}
	}
	if a.taskSort != taskSortCreated {
		sort.Slice(closed, func(i, j int) bool {
			x, y := closed[i], closed[j]
			if at, bt := taskClosedAt(x), taskClosedAt(y); at != bt {
				return at > bt
			}
			return x.ID > y.ID
		})
	}
	active, closed = slices.Clip(active), slices.Clip(closed)
	*last = taskSplit{of: tasks, active: active, closed: closed}
	return active, closed
}

// withoutTasks is tasks less the ones in drop, in the same order. It copies
// only when something goes, so splitTasks' kept slices are never written.
func withoutTasks(tasks, drop []heyaapi.Task) []heyaapi.Task {
	if len(drop) == 0 {
		return tasks
	}
	gone := make(map[int64]bool, len(drop))
	for _, task := range drop {
		gone[task.ID] = true
	}
	var kept []heyaapi.Task
	for i, task := range tasks {
		if gone[task.ID] {
			if kept == nil {
				kept = append(make([]heyaapi.Task, 0, len(tasks)), tasks[:i]...)
			}
			continue
		}
		if kept != nil {
			kept = append(kept, task)
		}
	}
	if kept == nil {
		return tasks
	}
	return kept
}

// taskSplit is splitTasks' last answer and the list it parted.
type taskSplit struct{ of, active, closed []heyaapi.Task }

// splitEarlierTasks folds into Earlier the tasks done, read and last moved over
// a day ago, as Sessions does with the done ones looked at.
// The age is the one each row shows, from the last report. The pinned ones
// never fold and come first.
func (a *App) splitEarlierTasks(snapshot appstate.Snapshot, tasks []heyaapi.Task) (shown, earlier []heyaapi.Task) {
	waiting := map[int64]bool{}
	for _, card := range openCards(snapshot) {
		waiting[cardOn(card, snapshot.Tasks)] = true
	}
	dayAgo := a.now().Add(-24 * time.Hour).UnixMilli()
	for _, task := range tasks {
		done := task.Status == "idle" && (task.DisplayState == "" || task.DisplayState == "done")
		if done && !task.Pinned && !task.Decide && !snapshot.TaskUnread[task.ID] && !waiting[task.ID] && a.sel != taskSel(task.ID) && taskLastAt(task) < dayAgo {
			earlier = append(earlier, task)
		} else {
			shown = append(shown, task)
		}
	}
	return pinnedFirst(shown), earlier
}

// earlierTasks is Tasks' fold for the old done ones, built as Sessions' is.
func (a *App) earlierTasks(c *ui.Context, snapshot appstate.Snapshot, earlier []heyaapi.Task, ruled bool) {
	if len(earlier) == 0 {
		return
	}
	p := kit.Colors(c.Theme().Dark)
	if ruled {
		kit.NavRule(c)
	}
	fold := ui.ButtonBase(c).Label(locales.NavEarlierTasks()).FillWidth().Padding(8, 12).Children(func() {
		ui.Row(c).Gap(6).AlignItems(ui.Center).Grow(1).Children(func() {
			ui.Text(c, locales.NavEarlierCount(len(earlier))).FontSize(kit.FontBody).TextColor(p.Ink3)
			ui.Spacer(c)
			chevron := "›"
			if a.tasksEarlierOpen {
				chevron = "⌄"
			}
			ui.Text(c, chevron).FontSize(kit.FontBody).TextColor(p.Ink3)
		})
	})
	if fold.Clicked() {
		a.tasksEarlierOpen = !a.tasksEarlierOpen
	}
	if !a.tasksEarlierOpen {
		return
	}
	for _, task := range earlier {
		kit.NavRule(c)
		a.taskRowNav(c, task, false, false)
	}
}

// taskLastAt is when a task last moved: its latest report, else its start
//.
func taskLastAt(task heyaapi.Task) int64 {
	return max(task.CreatedAt, task.ReportedAt)
}

// taskClosedAt falls back for tasks from before the server supplied closure time.
func taskClosedAt(task heyaapi.Task) int64 {
	if task.ClosedAt != nil {
		return *task.ClosedAt
	}
	return taskLastAt(task)
}

func taskRowAt(task heyaapi.Task) int64 {
	if (columnKnown(task) && task.Column == "closed" || !columnKnown(task) && !taskActive(task.Status)) && !task.Later {
		return taskClosedAt(task)
	}
	return taskLastAt(task)
}

// taskBefore is the order tasks list in within a group: the one that moved
// last first, so the times down a list only grow older; the number breaks a
// tie (, as on the iPhone).
func taskBefore(a, b heyaapi.Task) bool {
	if at, bt := taskLastAt(a), taskLastAt(b); at != bt {
		return at > bt
	}
	return a.ID > b.ID
}

func taskActive(status string) bool {
	switch status {
	case "running", "idle", "closing", "stopping":
		return true
	}
	return false
}

// navColumn is the left column.
func (a *App) navColumn(c *ui.Context, snapshot appstate.Snapshot) {
	p := kit.Colors(c.Theme().Dark)
	cards := openCards(snapshot)
	active, closed := a.splitTasks(snapshot.Tasks)
	anyActive := len(active) > 0
	// A report row in Needs you is the task's row; Tasks and Closed leave it
	// out rather than show it twice.
	reports := a.reportTasks(snapshot)
	active, closed = withoutTasks(active, reports), withoutTasks(closed, reports)
	active = withoutYou(active) // in 等你 as its row or its card, never also lower down
	waiting := map[int64]bool{}
	chatWaiting := false
	for _, card := range cards {
		if id := cardOn(card, snapshot.Tasks); id != 0 {
			waiting[id] = true
		} else {
			chatWaiting = true
		}
	}
	kit.SetMenuFloor(a.navWidth())
	ui.Column(c).Width(a.navWidth()).FillHeight().Background(p.Nav).
		BorderWidth(0, 1, 0, 0).BorderColor(p.Line).Children(func() {
		// New task stands apart from 要事 under it, which is the bigger
		// target: a click aimed at it fell there.
		ui.Column(c).Padding(14, 12, 6, 12).Gap(14).Children(func() {
			a.newTaskRow(c)
			navList(c, func() {
				a.highlightsRow(c, snapshot, chatWaiting)
			})
			// The features marked Top, as English.
			a.appsGroup(c, snapshot, true)
		})
		// Running, then Done, then Later, then Waiting: the place says the state
		// (ui_task_groups.go;, pins.go; 稍后 above 在等别的).
		later, active, closed := a.splitLater(active, closed)
		running, active := splitRunning(active)
		incomplete, active := splitIncomplete(active)
		a.showChosenGroup(map[string][]string{foldNeeds: a.needsOrder(snapshot), foldRunning: taskSels(running), foldDone: taskSels(active),
			foldLater: taskSels(later), foldWaiting: taskSels(incomplete), foldClosed: taskSels(closed)})
		// Needs you scrolls with the groups under it: pinned above them, an
		// opened "more" left the list too little room.
		ui.Scroll(c).Grow(1).Padding(0, 12, 14, 12).Children(func() {
			a.quietComputerBanners(c, snapshot.Tasks)
			a.needsGroup(c, snapshot) // with the new reports
			if len(running) > 0 {
				a.navFoldHeading(c, foldRunning, kit.IconSpinner, locales.NavRunning(), len(running), false, func() { a.taskSortButton(c) })
				a.markErrorLine(c)
			}
			if len(running) > 0 && !a.folded(foldRunning) {
				navList(c, func() {
					for i, task := range running {
						if i > 0 {
							kit.NavRule(c)
						}
						a.taskRowNav(c, task, waiting[task.ID], snapshot.TaskUnread[task.ID])
					}
				})
			}
			switch {
			case len(active) > 0:
				if len(running) > 0 {
					a.navFoldHeading(c, foldDone, kit.IconCheck, locales.NavDone(), len(active), false, nil)
				} else {
					a.navFoldHeading(c, foldDone, kit.IconCheck, locales.NavDone(), len(active), false, func() { a.taskSortButton(c) })
					a.markErrorLine(c)
				}
				if a.folded(foldDone) {
					break
				}
				navList(c, func() {
					shown, earlier := a.splitEarlierTasks(snapshot, active)
					for i, task := range shown {
						if i > 0 {
							kit.NavRule(c)
						}
						a.taskRowNav(c, task, waiting[task.ID], snapshot.TaskUnread[task.ID])
					}
					a.earlierTasks(c, snapshot, earlier, len(shown) > 0)
				})
			case len(running) == 0 && len(later) == 0 && len(incomplete) == 0:
				// Nothing open, or all of it in Needs you.
				navHeading(c, kit.IconList, locales.NavTasks(), 0)
				a.markErrorLine(c)
				navList(c, func() {
					empty := locales.NavNoTasks()
					if anyActive {
						empty = locales.NavNoOtherTasks()
					}
					ui.Text(c, empty).FontSize(kit.FontBody).TextColor(p.Ink2).Padding(6, 8)
				})
			}
			// 稍后 is the first group when nothing runs and nothing is done
			//.
			if len(later) > 0 {
				var sort func()
				if len(running) == 0 && len(active) == 0 {
					sort = func() { a.taskSortButton(c) }
				}
				a.navFoldHeading(c, foldLater, kit.IconBookmark, locales.NavLater(), len(later), false, sort)
				if sort != nil {
					a.markErrorLine(c)
				}
			}
			if len(later) > 0 && !a.folded(foldLater) {
				navList(c, func() {
					for i, task := range later {
						if i > 0 {
							kit.NavRule(c)
						}
						a.taskRowNav(c, task, waiting[task.ID], snapshot.TaskUnread[task.ID])
					}
				})
			}
			a.incompleteGroup(c, incomplete, snapshot.TaskUnread, len(running) == 0 && len(active) == 0 && len(later) == 0) // below 稍后
			if len(closed) > 0 {
				a.navFoldHeading(c, foldClosed, kit.IconStop, locales.NavClosed(), len(closed), false, nil)
				if !a.folded(foldClosed) {
					navList(c, func() {
						for i, task := range closed {
							if i > 0 {
								kit.NavRule(c)
							}
							a.taskRowNav(c, task, false, snapshot.TaskUnread[task.ID])
						}
					})
				}
			}
			a.appsGroup(c, snapshot, false)
			if a.sessionsShown { // kept as a separate view after removal from the sidebar
				a.sessionsGroup(c, snapshot)
			}
		})
		a.connectionLine(c, snapshot)
	})
}

// newTaskRow is New task, as tall as the rows under it; a click puts the
// caret in the box, as ⌘N does.
func (a *App) newTaskRow(c *ui.Context) {
	p := kit.Colors(c.Theme().Dark)
	row := ui.ButtonBase(c).FillWidth().Padding(12, 12).Radius(kit.RadiusBox).Border(1, p.Line).Background(p.Card)
	if a.sel == selNew {
		row.Bind(&a.navFocus).Border(1, p.Accent)
	} else if row.Hovered() {
		row.Background(p.Card2)
	}
	row.Children(func() {
		ui.Row(c).Gap(8).AlignItems(ui.Center).Grow(1).Children(func() {
			ui.Icon(c, kit.IconPlus).FontSize(15).TextColor(p.Ink)
			ui.Text(c, locales.NavNewTask()).FontSize(kit.FontBody).TextColor(p.Ink)
			ui.Spacer(c)
			shortcutChip(c, shortcutSymbols(a.shortcut("newTask")))
		})
	})
	if row.Clicked() {
		a.newTask()
	}
}

// shortcutChip is a row's key, printed at its right (⌘N, ⌘1, ⌘E), so the
// left column shows what the menu would.
func shortcutChip(c *ui.Context, key string) ui.Element {
	p := kit.Colors(c.Theme().Dark)
	return kit.TagText(c, key, p.Ink3, ui.Color{}, p.Line)
}

// cardRowNav is one card waiting: what it is, its preview, whose it is.
func (a *App) cardRowNav(c *ui.Context, card appstate.Card, snapshot appstate.Snapshot) {
	p := kit.Colors(c.Theme().Dark)
	row := a.navRow(c, cardSel(card))
	row.Children(func() {
		ui.Row(c).Gap(10).AlignItems(ui.Start).Grow(1).Children(func() {
			a.statusTile(c, "waiting", true)
			ui.Column(c).Gap(2).Grow(1).Children(func() {
				ui.Row(c).Gap(8).AlignItems(ui.Baseline).Children(func() {
					ui.Text(c, cardNavTitle(card, snapshot)).FontSize(kit.FontBody).TextColor(p.Ink).SingleLine().Grow(1)
					ui.Text(c, a.relative(card.CreatedAt)).FontSize(kit.FontBody).TextColor(p.Ink3)
				})
				if preview := cardPreview(card); preview != "" {
					ui.Text(c, preview).FontSize(kit.FontBody).TextColor(p.Ink2).SingleLine()
				}
				ui.Row(c).Gap(6).AlignItems(ui.Center).Children(func() {
					kit.TagText(c, locales.HighlightsNeedsYou(), p.Accent, p.AccentSoft, p.AccentLine).Bold()
					ui.Text(c, cardOwner(card, snapshot)).FontSize(kit.FontBody).TextColor(p.Ink3).SingleLine()
				})
			})
		})
	})
	// Enter on the row, rather than a click, goes on to the card's first
	// answer, so the keyboard reaches it in one step.
	keyboard := row.FocusVisible()
	if row.Clicked() {
		a.selectCard(card)
		if keyboard {
			a.cardFocusKey = card.Key()
			a.cardFocus.Focus(c)
		}
	}
}

func taskForCardRow(card appstate.Card, snapshot appstate.Snapshot) (heyaapi.Task, bool) {
	id := cardOn(card, snapshot.Tasks)
	for _, task := range snapshot.Tasks {
		if task.ID == id {
			return task, true
		}
	}
	return heyaapi.Task{}, false
}

func cardNavTitle(card appstate.Card, snapshot appstate.Snapshot) string {
	if task, ok := taskForCardRow(card, snapshot); ok {
		if (columnKnown(task) || task.Icon != "") && task.Column != "you" {
			if task.Title != "" {
				return task.Title
			}
			return taskNumber(task.ID)
		}
		if task.Column == "you" && task.Activity != nil && task.Activity.Kind == "you" && task.Activity.Why != "" {
			return task.Activity.Why
		}
	}
	return cardKindTitle(card)
}

func cardKindTitle(card appstate.Card) string {
	switch {
	case card.Target == "approval":
		return locales.NavRunCommand()
	case card.Question != nil && card.Question.Kind == "plan":
		return locales.NavConfirmPlan()
	default:
		return locales.NavQuestion()
	}
}

// cardPreview is what an approval is for, or the question, on one line. A
// command means nothing at a glance: its heading says what it is.
func cardPreview(card appstate.Card) string {
	text := ""
	switch {
	case card.Approval != nil:
		text = card.Approval.Preview
		if card.Approval.Tool == "Bash" || strings.TrimSpace(text) == "" {
			text = cardHeading(card)
		}
	case card.Question != nil && card.Question.Kind == "plan":
		text = ""
	case card.Question != nil:
		text = card.Question.Item.Question
	}
	line, _, _ := strings.Cut(strings.TrimSpace(text), "\n")
	return line
}

// taskStatusWord is the task's state in the current UI language.
// taskNumber is how reports name a task:.
func taskNumber(id int64) string { return fmt.Sprintf("#%d", id) }

func taskStatusWord(status string) string {
	switch status {
	case "running":
		return locales.NavRunning()
	case "idle":
		return locales.NavDone()
	case "closing":
		return locales.NavClosing()
	case "stopping":
		return locales.NavStopping()
	case "closed":
		return locales.NavClosed()
	case "stopped":
		return locales.NavStopped()
	case "error", "failed":
		return locales.NavError()
	case "waiting", "blocked":
		return locales.NavWaiting()
	default:
		return appstate.TaskStatusLabel(status)
	}
}

// connectionWord is the link's state in words: the settings gear's tooltip, and beside it while cut off.
func connectionWord(snapshot appstate.Snapshot) string {
	switch {
	case snapshot.Connection == appstate.Connected && snapshot.Session.Rotating:
		return locales.NavRotating()
	case snapshot.Connection == appstate.Connected:
		return locales.NavOnline()
	case snapshot.Note != "":
		return snapshot.Note
	default:
		return snapshot.Connection.Label()
	}
}

// navList is a left-column group: navGroup's white card with 4 points of room
// inside, so a chosen row is a rounded ground inside the card and the card's
// edge stays when its only row is chosen, plus a faint shadow that lifts it
// off the column. Pages keep navGroup.
func navList(c *ui.Context, rows func()) {
	p := kit.Colors(c.Theme().Dark)
	ui.Column(c).FillWidth().Radius(kit.RadiusBox).Background(p.Card).Border(1, p.Line).
		Shadow(0, 1, 3, 0, kit.ShadowColor(p, 0.06)).Padding(4).Children(rows)
}

// navHeading is a group's title: a small icon, the name, the count.
func navHeading(c *ui.Context, icon *ui.SVG, title string, count int) {
	navHeadingEnd(c, icon, title, count, nil)
}

// navHeadingEnd is navHeading with something at the row's end.
func navHeadingEnd(c *ui.Context, icon *ui.SVG, title string, count int, end func()) {
	p := kit.Colors(c.Theme().Dark)
	ui.Row(c).Gap(8).AlignItems(ui.Center).Padding(16, 8, 8, 8).Children(func() {
		ui.Box(c).Size(22, 22).Radius(kit.RadiusControl).Background(p.Card2).Children(func() {
			ui.Icon(c, icon).FontSize(13).TextColor(p.Ink2).Margin(ui.Auto)
		})
		ui.Text(c, title).FontSize(kit.FontBody).Bold().TextColor(p.InkStrong)
		ui.Textf(c, "%d", count).FontSize(kit.FontBody).TextColor(p.Ink3)
		if end != nil {
			ui.Spacer(c)
			end()
		}
	})
}

// navRow is the row that chooses id: an accent ground while chosen,
// when the arrows bring the focus to it. Its focus ring is inside it, as the
// group clips. The same task or session further down (in Tasks while its
// card is in Needs you; a report row is not repeated) wears the ground
// too, without the focus
// (: the old.08 ground was
// no darker than a hovered row, and the Tasks row stayed plain).
func (a *App) navRow(c *ui.Context, id string) ui.Element {
	p := kit.Colors(c.Theme().Dark)
	chosen := a.navCurrent() == id
	shown := chosen || a.sel == id && a.liveCard() == ""
	// Inside navList's 4 points: 8 here keeps the text where 12 put it.
	row := kit.InsetRing(ui.ButtonBase(c).FillWidth().Padding(10, 8).Radius(kit.RadiusControl), kit.RadiusControl)
	if chosen {
		row.Bind(&a.navFocus)
	}
	switch {
	case shown:
		row.Background(navChosen(p))
	case row.Hovered():
		row.Background(p.Card2)
	}
	return row
}

// navIcon is a row's icon in its small square; a card's is on the accent.
func navIcon(c *ui.Context, icon *ui.SVG, accent bool) {
	p := kit.Colors(c.Theme().Dark)
	box := ui.Box(c).Size(30, 30).Radius(kit.RadiusControl).Background(p.Card2)
	color := p.Ink2
	if accent {
		box.Background(p.AccentSoft)
		color = p.Accent
	}
	box.Children(func() {
		ui.Icon(c, icon).FontSize(15).TextColor(color).Margin(ui.Auto)
	})
}

// pill is a state in a thin outline; the accent one says it waits on you.
func pill(c *ui.Context, text string, accent bool) ui.Element {
	p := kit.Colors(c.Theme().Dark)
	border, color := p.Line, p.Ink2
	if accent {
		border, color = p.AccentLine, p.Accent
	}
	return kit.TagText(c, text, color, ui.Color{}, border)
}

// navChosen is the chosen row's ground: the accent at.16 (dark.22), so it
// stands out from a hovered row on the white group card.
func navChosen(p kit.Palette) ui.Color {
	if p.Dark {
		return p.Accent.Alpha(0.11)
	}
	return p.Accent.Alpha(0.16)
}
