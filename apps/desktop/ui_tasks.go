package main

import (
	"fmt"
	"os"
	"heya/apps/desktop/locales"
	"slices"
	"strings"
	"time"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
)

// taskTileState maps the task contract and its pending approval to the shared
// session glyphs. The contract has no error/waiting status yet; keep explicit
// mappings for those rather than ever showing them as a successful check.
func taskTileState(status string, waiting, unread bool) (state string, accent bool) {
	switch status {
	case "closed", "stopped":
		return "done", false
	case "error", "failed":
		return "error", true
	}
	if waiting || status == "waiting" || status == "blocked" {
		return "waiting", true
	}
	switch status {
	case "running", "closing", "stopping":
		return "working", false
	case "idle":
		return "done", unread
	default:
		return "unknown", false
	}
}

// taskRowNav uses the same square, spacing and type as a session row.
func (a *App) taskRowNav(c *ui.Context, task heyaapi.Task, waiting, unread bool) {
	a.taskNavRow(c, task, waiting, unread, false)
}

func (a *App) taskNavRow(c *ui.Context, task heyaapi.Task, waiting, unread, report bool) {
	p := kit.Colors(c.Theme().Dark)
	state, label, tip, id, accent := taskNavStatus(task, waiting, unread, report)
	// Resting on the row only says what runs on; the status word is already on
	// the row, so no tooltip repeats it.
	row := a.navRow(c, id)
	if tip != "" {
		row = row.Tooltip(tip)
	}
	pinned := a.taskMenu(c, row, task)
	row.Children(func() {
		look := taskLook(task, state, report, accent, a.now()) // in Running or Done
		ui.Row(c).Grow(1).Gap(10).AlignItems(ui.Start).Children(func() {
			tile, tileAccent, stale := taskNavTile(task, state, report, accent, look.stale)
			a.taskTile(c, tile, tileAccent, stale)
			ui.Column(c).Grow(1).Gap(4).Children(func() {
				ui.Row(c).Gap(8).AlignItems(ui.Center).Children(func() {
					// The pin and the unread dot go after the title, so every
					// title starts at one edge ( 细节普查: they pushed it right).
					ui.Text(c, task.Title).FontSize(kit.FontBody).Bold().TextColor(p.Ink).SingleLine().Grow(1).Shrink(1).MinWidth(0)
					pinIcon(c, pinned)
					unreadDot(c, unread && columnKnown(task))
					ui.Text(c, a.relative(taskRowAt(task))).FontSize(kit.FontCaption).TextColor(p.Ink3).SingleLine()
				})
				ui.Row(c).Gap(6).AlignItems(ui.Center).Children(func() {
					// The number reports use, on the second line so the title
					// starts at the edge (「把编号放到第二排吧」); one line high like the place.
					ui.Text(c, taskNumber(task.ID)).Font("monospace").FontSize(kit.FontCaption).LineHeight(1).TextColor(p.Ink3).SingleLine()
					a.dispatchCount(c, a.state.Snapshot(), heyaapi.DispatchOwner{Kind: "task", Task: task.ID})
					a.taskRowLabel(c, task, look, label, accent)
					taskPlace(c, task, row.Hovered() || a.navCurrent() == id, look.underway || look.quiet && task.WaitingFor != nil)
				})
				if look.childTitle != "" {
					ui.Text(c, look.childTitle).FontSize(kit.FontCaption).TextColor(p.Ink2).SingleLine()
				}
				a.boardRowCounts(c, task, p) // a parent's children's bar and 做完/总数
			})
		})
	})
	if row.Clicked() {
		a.selectTask(task.ID)
	}
}

// newTaskPane starts a task: one box for what to do, the directory and
// the agent under it. heya names the task from what it says.
func (a *App) newTaskPane(c *ui.Context, snapshot appstate.Snapshot) {
	p := kit.Colors(c.Theme().Dark)
	ui.Scroll(c).Grow(1).Padding(36, 40).Children(func() {
		ui.Column(c).MaxWidth(760).FillWidth().Margin(0, ui.Auto).Gap(14).Children(func() {
			ui.Text(c, locales.TasksNew()).FontSize(kit.FontTitle).Bold().TextColor(p.InkStrong)
			a.composerView(c, composer{
				draft:       &a.newDraft,
				placeholder: locales.TasksPlaceholder(),
				minLines:    6,
				maxLines:    16,
				autoFocus:   true,
				focus:       &a.focusNew,
				enabled:     true,
				busy:        a.taskCreating,
				private:     a.lock.on,
				attach:      true,
				send:        func(text string, attachments []string) { a.submitTask(snapshot, text, attachments) },
			})
			// The options sit under the box, not in its bar beside Send: the
			// page has room, and in the bar a narrow window folded them into
			// two cramped lines around Send.
			ui.Column(c).FillWidth().Gap(2).Padding(6).Radius(kit.RadiusBox).Background(p.Card).Border(1, p.ButtonLine).
				Children(func() { a.newTaskChips(c, snapshot) })
			ui.Checkbox(c, &a.newAutopilot, locales.AutopilotMode()).Disabled(a.lock.on || (a.newComputer != "" && a.newComputer != "local"))
			if a.taskCreating {
				ui.Row(c).Gap(6).AlignItems(ui.Center).Children(func() {
					a.spinner(c)
					ui.Text(c, locales.TasksStarting()).FontSize(kit.FontBody).TextColor(p.Ink2)
				})
			}
			if a.taskFormErr != "" && a.taskFormFor != a.taskFormKey() {
				a.taskFormErr = "" // the owner changed what it was about: it no longer says why
			}
			if a.taskFormErr != "" {
				kit.ErrorRow(c, taskFormError(a.taskFormErr))
			}
			a.lockArea(c)
			a.startersView(c, snapshot)
		})
	})
	a.startedToast(c, p)
}

// newTaskChips are the new task's options, a row each in the card under
// the box: the model, its lock, delegation, the directory and the machine.
func (a *App) newTaskChips(c *ui.Context, snapshot appstate.Snapshot) {
	// Who does it first, then where (「把排序也优化一下」): model, lock and
	// delegation, which hangs on both; then the directory and the machine.
	// The model × computer table is asked for here, not inside the model row: it decides whether that row shows.
	a.refreshTaskOptions(c)
	seats := leadSeats(snapshot.Seats)
	if len(seats) > 0 || a.taskOptions != nil {
		a.seatChip(c, snapshot, seats)
	}
	// A friend's Mac, its seats ordered from its accounts rather than a seat
	// table, has no use for the lock or a per-task delegation pick: the
	// task follows the default split, as it does when they are left alone.
	if len(seats) > 0 && snapshot.SeatPlan.Recommended == nil {
		a.lockChip(c, snapshot)
		if !a.lock.on && !a.dispatchUnsupported() {
			a.dispatchChip(c, snapshot)
		}
	}
	dir := a.newDir
	if dir == "" {
		dir = locales.TasksDefault()
	}
	menuField(c, kit.IconFolder, locales.TasksOptionWhere(), shortPath(dir), a.newDir != "", &a.dirMenu, locales.TasksWhere(), func() {
		if menuItem(c, locales.TasksDefault(), locales.TasksTaskFolder(), false, a.newDir == "") {
			a.newDir, a.dirMenu = "", false
		}
		if recent := recentDirs(snapshot.TaskDirs, a.recentDirs); len(recent) > 0 {
			menuRule(c)
			menuHeading(c, locales.TasksRecent())
			for _, recent := range recent {
				if menuItem(c, shortPath(recent), "", true, a.newDir == recent) {
					a.newDir, a.dirMenu = recent, false
				}
			}
		}
		menuRule(c)
		if menuItem(c, locales.TasksChooseFolderMenu(), "", false, false) {
			a.dirMenu = false
			a.chooseFolder()
		}
	})
	a.computerChip(c, snapshot)
}

// taskSeat is the seat the new task goes with: the one chosen, unless it is
// gone, cannot lead or is off since, when it is Default (none known yet keeps it).
func (a *App) taskSeat(snapshot appstate.Snapshot) string {
	if a.newSeat == "" || len(snapshot.Seats) == 0 {
		return a.newSeat
	}
	if aiPaused(snapshot, a.newSeat) {
		return ""
	}
	for _, seat := range leadSeats(snapshot.Seats) {
		if seat.Name == a.newSeat {
			return a.newSeat
		}
	}
	return ""
}

// chooseFolder asks the system for a directory; daemon and App share the
// Mac, so its path is the task's cwd as it is.
func (a *App) chooseFolder() {
	win := a.mainWindow()
	a.run(func() {
		paths, err := mygo.Dialog.Open(mygo.OpenDialogOptions{
			Parent:      win,
			Title:       locales.TasksChooseFolder(),
			ButtonLabel: locales.TasksChoose(),
			Directory:   true,
		})
		if err != nil || len(paths) == 0 {
			return
		}
		a.uiUpdate(func() {
			a.newDir = paths[0]
			a.rememberDir(paths[0])
		})
	})
}

// rememberDir keeps the last few directories chosen, newest first.
func (a *App) rememberDir(dir string) {
	kept := []string{dir}
	for _, other := range a.recentDirs {
		if other != dir && len(kept) < 6 {
			kept = append(kept, other)
		}
	}
	a.recentDirs = kept
}

// recentDirs are the directories tasks worked in, which heya keeps (used last
// first), then the ones chosen here that no task has used yet.
func recentDirs(used, chosen []string) []string {
	dirs := append([]string(nil), used...)
	for _, dir := range chosen {
		if !slices.Contains(dirs, dir) {
			dirs = append(dirs, dir)
		}
	}
	return dirs
}

// shortPath writes the home directory as ~.
func shortPath(path string) string {
	if home, err := os.UserHomeDir(); err == nil && home != "" {
		if path == home {
			return "~"
		}
		if rest, ok := strings.CutPrefix(path, home+"/"); ok {
			return "~/" + rest
		}
	}
	return path
}

func leadSeats(seats []heyaapi.Seat) []heyaapi.Seat {
	var lead []heyaapi.Seat
	for _, seat := range seats {
		if seat.CanLead {
			lead = append(lead, seat)
		}
	}
	return lead
}

// taskModelName is the model a task runs on and its tier, or its seat when
// the model has no tidy name (a local one), or Default for an old task. What
// its session really runs on comes first once the detail has it, marked when
// Opus's safeguards put that model in: "Opus 4.8（被安全机制换的）· low".
func taskModelName(task heyaapi.Task, seats []heyaapi.Seat) string {
	label := locales.TasksDefault()
	if task.Seat != nil && *task.Seat != "" {
		label = *task.Seat
		for _, seat := range seats {
			if seat.Name == *task.Seat {
				label = seatModelLabel(seat)
			}
		}
	}
	if actual := task.Actual; actual != nil {
		name, sep := modelName(&actual.Model, label), " · "
		if actual.Switched != nil {
			// A full-width bracket needs no space before the dot.
			name, sep = locales.TasksSwitched(name), "· "
		}
		if actual.Effort != nil && *actual.Effort != "" {
			name += sep + effortLabel(*actual.Effort)
		}
		return name
	}
	return modelEffort(task.Model, task.Effort, label)
}

func (a *App) openTask(id int64) {
	ctx := a.context()
	a.run(func() { a.state.OpenTask(ctx, id) })
}

// taskDetail is a task in the right column: its title and Close, its
// timeline, then its step, the cards it waits on and the box to speak to it.
func (a *App) taskDetail(c *ui.Context, snapshot appstate.Snapshot) {
	p := kit.Colors(c.Theme().Dark)
	id := a.selectedTask()
	detail := snapshot.Task
	if detail != nil && detail.Task.ID != id {
		detail = nil
	}
	task, listed := heyaapi.Task{}, false
	for _, t := range snapshot.Tasks {
		if t.ID == id {
			task, listed = t, true
		}
	}
	if detail != nil {
		task, listed = detail.Task, true
	}
	a.taskHeader(c, snapshot, id, task, listed)
	// The timeline is a list that follows its end (「消息已经
	// 发出去了，需要拉到底部」); what the task does now and the cards it waits
	// on sit under it, over the box (taskFooter).
	type taskRow struct {
		key  string
		draw func()
	}
	var rows []taskRow
	ringRow := -1 // the entry a search result opened
	if detail == nil {
		rows = append(rows, taskRow{"loading", func() {
			if snapshot.TaskLoading || snapshot.TaskID == id && snapshot.TaskError == "" {
				a.skeleton(c, kit.SkeletonTimeline, locales.TasksLoading())
			}
			if snapshot.TaskError != "" {
				kit.ErrorRow(c, snapshot.TaskError)
			}
		}})
	} else {
		// What still waits is in the queue bar over the box, where it can be
		// edited or taken back; the timeline has what went in, so no message
		// is in both.
		// While the kept record shows, nothing acts on it: it may be
		// answered already (codex 评审).
		kept := snapshot.TaskLoading
		if detail.Autopilot != nil {
			rows = append(rows, taskRow{"autopilot", func() { a.taskAutopilot(c, detail, kept) }})
		}
		queue := snapshot.Queue.Task(id)
		waiting := map[int64]bool{}
		for _, item := range queue.Items {
			waiting[item.ID] = true
		}
		// What the task and heya said since anyone last spoke to the task
		// offers the replies written for the owner while the box is there
		// and the task waits; a click is a message from the box (		// 「点了后就类似我在会话窗口回复」).
		offerFrom := 0
		for i, entry := range detail.Timeline {
			if entry.Kind == "owner" || entry.Kind == "heya" {
				offerFrom = i + 1
			}
		}
		var offer *replyOffer
		if !kept && taskActive(detail.Task.Status) && !(detail.Task.Status == "running" && !queue.Paused) {
			offer = &replyOffer{send: func(text string) { a.sendTaskMessage(id, text, nil, nil, "action") }, busy: a.state.TaskSending(id)}
		}
		took, _ := turnTimes(detail.Timeline)
		var pics []galleryPic
		for _, entry := range detail.Timeline {
			switch {
			case entry.Status == "queued" && waiting[entry.ID], entry.Kind == "heya" && entry.Note != "":
			case entry.Kind == "report" || entry.Kind == "review":
				pics = reportPics(pics, entry.Attachments)
			default:
				pics = messagePics(pics, entry.Attachments)
			}
		}
		for i, entry := range detail.Timeline {
			if entry.Status == "queued" && waiting[entry.ID] {
				continue
			}
			entryOffer := offer
			if i < offerFrom {
				entryOffer = nil
			}
			// A report the owner can answer by itself: Reply puts it, or
			// the part of it selected, over the box.
			var answer func(quote string)
			if entry.Ref != "" && taskActive(detail.Task.Status) {
				answer = func(quote string) {
					a.focusTaskReply = true
					a.taskReplying[id] = &heyaapi.TaskReply{Ref: entry.Ref, Kind: entry.Kind, At: entry.At, Text: strings.Join(strings.Fields(entry.Text), " "), Quote: clipQuote(quote)}
				}
			}
			if entry.Ref != "" && entry.Ref == a.taskJump {
				a.taskList.ScrollTo(len(rows), ui.Start)
				a.taskJump = ""
			}
			if at := len(rows); a.findRings(taskSel(id), entry.At, entry.Kind, 0, func() { a.taskList.ScrollTo(at, ui.Center) }) {
				ringRow = at
			}
			rows = append(rows, taskRow{fmt.Sprintf("entry:%d:%s:%d", entry.At, entry.Kind, i), func() {
				a.gallery = pics
				a.timelineEntry(c, id, fmt.Sprintf("task/%d/%d:%s:%d", id, entry.At, entry.Kind, i), entry, took[i], entryOffer, answer)
				a.gallery = nil
			}})
		}
		for _, message := range a.state.TaskMessages(id) {
			if !shownOnPage(message, detail, queue) {
				rows = append(rows, taskRow{"sending:" + message.ClientID, func() { a.taskMessageRow(c, id, message) }})
			}
		}
		if len(rows) == 0 {
			rows = append(rows, taskRow{"empty", func() { ui.Text(c, locales.TasksEmpty()).FontSize(kit.FontBody).TextColor(p.Ink2) }})
		}
		queued := len(snapshot.Queue.Task(id).Items)
		advice := !kept && askedToDecide(detail, queued) && !a.answered(id, detail)
		a.adviceNote(id, detail, queued, kept, advice)
		if advice {
			last := detail.Timeline[len(detail.Timeline)-1]
			rows = append(rows, taskRow{fmt.Sprintf("decide:%d", last.At), func() {
				ui.Row(c).Children(func() {
					if kit.PrimaryButton(c, adviceButton()).Tooltip(locales.TasksSendAdvice(suggestReply())).Clicked() {
						a.sendTaskMessage(id, suggestReply(), nil, nil, "action")
					}
				})
			}})
		}
	}
	a.taskList.Key = func(i int) any { return rows[i].key }
	// Under a child's record the page holds its place:
	// what arrives meanwhile is there when the layer closes.
	a.taskList.FollowEnd = !a.child.fullOpen
	a.taskList.FollowAnimation = &ui.Smooth
	ui.List(c, &a.taskList, len(rows), func(i int) {
		ringed(ui.Column(c).FillWidth().Padding(6, 28).Gap(12), p, i == ringRow).Children(rows[i].draw)
	}).Grow(1).Padding(10, 0)
	a.taskFooter(c, snapshot, id, detail)
}

// taskFooter is what is latest, under the timeline and over the box, as in
// the main chat: the cards the task waits on, answered in place (// 2026-10-29「授权也应该在会话底部」), and its step while it works, so
// neither is ever scrolled away above old messages.
func (a *App) taskFooter(c *ui.Context, snapshot appstate.Snapshot, id int64, detail *heyaapi.TaskDetail) {
	p := kit.Colors(c.Theme().Dark)
	// The task's own cards and its subtasks': a subtask has no page of its
	// own, so its card is answered here.
	var cards []appstate.Card
	for _, card := range snapshot.Pending {
		if cardOn(card, snapshot.Tasks) == id {
			cards = append(cards, card)
		}
	}
	var children []heyaapi.TaskChild
	step, background, failure, active := "", "", "", false
	var running []backgroundLine
	if detail != nil {
		step, failure, active = taskStepText(detail, a.now()), snapshot.TaskError, taskActive(detail.Task.Status)
		children = detail.Task.Children
		// The turn's age moves on by itself, as the main chat's round does.
		if _, start := turnTimes(detail.Timeline); detail.Task.Status == "running" && start > 0 {
			c.After(elapsedNext(a.now().UnixMilli() - start))
		}
		background, running = taskBackgroundLines(detail.Task, a.now())
		// Each says how long it has run, so the pane redraws when one reads
		// differently, as the main chat's round does.
		if next := backgroundNext(detail.Task, a.now()); next > 0 {
			c.After(next)
		}
	}
	owner := heyaapi.DispatchOwner{Kind: "task", Task: id}
	if len(cards) == 0 && len(children) == 0 && step == "" && background == "" && failure == "" && !active && snapshot.SeatStatus == nil {
		return
	}
	// Every subtask's approval or question card is answered in the conversation
	// here, under a line naming the child, once: the board never draws it and
	// the buttons stay in the main window.
	waiting := 0
	for _, card := range cards {
		if cardChild(card, snapshot.Tasks) != 0 {
			waiting++
		}
	}
	ui.Column(c).Padding(10, 28, 16, 28).Gap(8).Children(func() {
		for _, card := range cards {
			child := cardChild(card, snapshot.Tasks)
			if child == 0 {
				a.cardView(c, card, snapshot, false)
				continue
			}
			title := childCardTitle(children, snapshot.Tasks, id, child)
			ui.Column(c).Gap(4).Children(func() {
				ui.Text(c, childCardFrom(child, title)).FontSize(kit.FontCaption).TextColor(p.Ink3).SingleLine()
				a.cardView(c, card, snapshot, false)
			})
		}
		if step != "" {
			ui.Row(c).Gap(8).AlignItems(ui.Center).Children(func() {
				if detail.Task.Status == "running" {
					a.spinner(c)
				}
				ui.Text(c, step).FontSize(kit.FontBody).TextColor(p.Ink2).LineHeight(1.35).Pretty().Grow(1)
			})
		}
		if background != "" {
			a.taskBackgroundView(c, id, background, running)
		}
		if failure != "" {
			kit.ErrorRow(c, failure)
		}
		a.boardFoldLineIfShut(c, id, children, waiting, p)
		if active {
			a.taskComposer(c, detail, snapshot.Queue.Task(id), snapshot)
		}
		a.dispatchStatus(c, snapshot, owner)
	})
}

// taskStepText is a running task's turn in the main chat's words: how long
// it has run when the timeline says when it started, then its latest step;
// a task that is not working says only the step it still has, if any.
func taskStepText(detail *heyaapi.TaskDetail, now time.Time) string {
	if detail.Task.Status != "running" {
		if step := detail.Task.Step; step != nil && step.Summary != "" {
			return locales.TasksRecentStep(step.Summary)
		}
		return ""
	}
	line := locales.TasksWorkingChinese()
	if _, start := turnTimes(detail.Timeline); start > 0 {
		line = locales.TasksWorkingTime(elapsedText(max(0, now.UnixMilli()-start)))
	}
	if step := detail.Task.Step; step != nil && step.Summary != "" {
		line = locales.TasksWorkingStep(line, step.Summary)
	}
	return line
}

// turnTimes reads from a task's timeline how long each finished turn took,
// by the index of the report that ended it, and when the turn under way
// started (0 for none). A turn starts with the earliest words it took in,
// but not before the report ahead of it: words queued behind a turn wait for
// it (, each reply under how long it took). Words of a
// turn cut short start nothing; a report with no words before it, no time.
func turnTimes(timeline []heyaapi.TaskTimelineEntry) (took map[int]int64, current int64) {
	took = map[int]int64{}
	var words, now, lastEnd int64
	earliest := func(at, than int64) int64 {
		if than == 0 || at < than {
			return at
		}
		return than
	}
	for i, entry := range timeline {
		switch entry.Kind {
		case "owner", "heya":
			switch entry.Status {
			case "sending", "sent":
				now = earliest(entry.At, now)
			case "", "answered":
				words = earliest(entry.At, words)
			}
		case "report":
			if start := max(words, lastEnd); words > 0 && entry.At > start {
				took[i] = entry.At - start
			}
			words, lastEnd = 0, entry.At
		}
	}
	if now > 0 {
		current = max(now, lastEnd)
	}
	return took, current
}

// taskStillRunning is an idle task, done by its status, that left commands
// or agents running in the background; an error stays an error, and a server
// it left up is no work under way (老板 「启动了个后台服务，就一直在
// running，看起来就好像没干完似的」).
func taskStillRunning(task heyaapi.Task) bool { return task.StillRunning() }

// taskComposer speaks to the task. Its directory and agent are fixed once
// it starts, so the bar only shows them.
func (a *App) taskComposer(c *ui.Context, detail *heyaapi.TaskDetail, queue heyaapi.QueueView, snapshot appstate.Snapshot) {
	seats := snapshot.Seats
	p := kit.Colors(c.Theme().Dark)
	id := detail.Task.ID
	sending, sendErr := a.state.TaskSending(id), a.taskSendErr[id]
	draft := a.taskDraft(id)
	a.warmTyping(id, *draft)
	// Footer status rows come and go; the composer's parent must keep its
	// identity too, or the keyed editor below it is rebuilt and loses focus.
	ui.Column(c).Key(draft).Gap(6).Children(func() {
		a.queueBar(c, queue, draft, true)
		if reply := a.taskReplying[id]; reply != nil {
			ui.Row(c).Gap(8).AlignItems(ui.Center).Padding(0, 4).Children(func() {
				ui.Text(c, "↩ "+replyBoxLine(reply)).FontSize(kit.FontBody).TextColor(p.Ink2).SingleLine().Grow(1).Shrink(1)
				if kit.CompactOutlineButton(c, locales.TasksCancel()).Tooltip(locales.TasksCancelTip()).Clicked() {
					delete(a.taskReplying, id)
				}
			})
		}
		a.composerView(c, composer{
			draft:       draft,
			taskId:      id,
			placeholder: locales.TasksMessage(),
			focus:       &a.focusTaskReply,
			minLines:    2,
			maxLines:    8,
			enabled:     true,
			busy:        sending,
			private:     detail.Task.Locked != nil,
			quiet:       a.taskSendQuiet(c, id),
			// A paused queue is not work: the task waits for the owner.
			working: detail.Task.Status == "running" && !queue.Paused,
			// ■ only interrupts: the task, its workspace and context stay.
			stop: func() { a.interruptTask(id) },
			chips: func() {
				a.taskUndoButton(c, detail, draft, sending)
				a.taskDirChip(c, detail.Task, snapshot)
				// On another Mac: an icon only, the header names it.
				if detail.Task.Machine != "" {
					machineIcon(c, machineName(snapshot.Tasks, detail.Task))
				}
				a.taskModelChip(c, detail.Task, seats, snapshot)
				lockedChip(c, detail.Task)
			},
			attach:  true,
			suggest: taskSuggestReply(detail, len(queue.Items)),
			asks:    quickAsks(),
			send: func(text string, attachments []string) {
				a.sendTaskMessage(id, text, attachments, a.taskReplying[id], "composer")
			},
		})
		if sendErr != "" {
			kit.ErrorRow(c, sendErr)
		}
	})
}

// suggestReply goes with what the task recommended in its report (// 2026-10-30「经常需要按照建议做」).
func suggestReply() string { return locales.TasksSuggestion() }

// quickReply is words sent in one click under an English label.
type quickReply struct{ label, text string }

// quickAsks sit in the main chat's box and a task's: carry on a turn cut
// short (a restart, say) or ask how it is going (// 「把怎么样了加到快捷栏」「再加个继续的按钮吧，都用英文」).
// chineseAsk asks the agent to answer in Chinese whatever the app's
// language.
const chineseAsk = "用中文回答" // l10n:content 发给 Agent 的话，不随界面语言变

func quickAsks() []quickReply {
	return []quickReply{{locales.CommonContinue(), locales.CommonContinue()}, {locales.ComposerChinese(), chineseAsk}, {locales.TasksProgressQuestion(), locales.TasksProgressMessage()}}
}

// taskSuggestReply offers suggestReply once the task has reported, except
// while the button under the report offers it (askedToDecide).
func taskSuggestReply(detail *heyaapi.TaskDetail, queued int) string {
	if askedToDecide(detail, queued) {
		return ""
	}
	for _, entry := range detail.Timeline {
		if entry.Kind == "report" {
			return suggestReply()
		}
	}
	return ""
}

// warmTyping wakes a task asleep once its box has words:
// the process starts while the owner writes, so Send goes in at once instead
// of after a 2–4 s wake. Once a minute per task at most.
func (a *App) warmTyping(id int64, draft string) {
	if strings.TrimSpace(draft) == "" {
		return
	}
	now := time.Now()
	if at, ok := a.taskWarmed[id]; ok && now.Sub(at) < time.Minute {
		return
	}
	if a.taskWarmed == nil {
		a.taskWarmed = map[int64]time.Time{}
	}
	a.taskWarmed[id] = now
	ctx := a.context()
	a.run(func() { _ = a.state.WarmTask(ctx, id) })
}

func (a *App) interruptTask(id int64) {
	ctx := a.context()
	a.run(func() { _ = a.state.InterruptTask(ctx, id) })
}

// confirmClose asks before closing a task: it ends the work in progress,
// and the task stays readable under Closed.
func (a *App) confirmClose(id int64, queued int) {
	a.confirmTaskClose(id, id, queued, locales.TasksCloseQuestion())
}

func (a *App) confirmTaskClose(page, id int64, queued int, question string) {
	detail := locales.TasksCloseDetail()
	if queued > 0 {
		detail = locales.TasksCloseQueued(queued)
	}
	a.run(func() {
		if !a.confirm(locales.TasksCloseTitle(), question, detail, locales.TasksClose()) {
			return
		}
		_ = a.state.ActOnTask(a.context(), page, id, "close", "")
	})
}

// noTaskDispatch checks choices, never the translated chip text.
func (a *App) noTaskDispatch() bool {
	if len(a.newAllow) != 3 {
		return false
	}
	for _, role := range taskRoles() {
		if seat, ok := a.newAllow[role.key]; !ok || seat != nil {
			return false
		}
	}
	return true
}

// A form error belongs to the choices it was about: turning the lock off, or picking
// another model, computer or folder, takes it away rather than leaving it as if still true.
func (a *App) taskFormKey() string {
	return fmt.Sprint(a.lock.on, a.newModel, a.newSeat, a.newComputer, a.newDir)
}
func (a *App) setTaskFormErr(msg string) { a.taskFormErr, a.taskFormFor = msg, a.taskFormKey() }

// Local form errors retain their meaning until the frame renders them.
func taskFormError(code string) string {
	switch code {
	case "l10n:taskLockChooseSeat":
		return locales.TaskLockChooseSeat()
	case "l10n:taskLockNoMaker":
		return locales.TaskLockNoMaker()
	}
	return code
}
