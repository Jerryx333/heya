package main

import (
	"context"
	"encoding/json"
	"os"
	"heya/apps/desktop/internal/flavor"
	"heya/apps/desktop/locales"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
)

// taskPagePrefs is how the owner set up the top of a task's page (//):
// the block folded to its title line, the same on every task and kept
// across restarts; Open in Terminal hidden unless Settings → 主题 → 任务页
// shows it. An old hideTerminal is not read: hidden
// is the default now. The subtasks board is not kept here at all: it starts
// shut on every task and Heya start,
// so an old boardOpenByOwner key in the file is ignored and never written back.
type taskPagePrefs struct {
	HeaderFolded bool `json:"headerFolded,omitempty"`
	ShowTerminal bool `json:"showTerminal,omitempty"`
}

// defaultTaskPageFile is ~/.config/heya/task-page.json, next to the theme.
func defaultTaskPageFile() string {
	home, err := os.UserHomeDir()
	if err != nil {
		return ""
	}
	return filepath.Join(home, ".config", flavor.ConfigDir(), "task-page.json")
}

// loadTaskPage reads the saved setup; none or a broken file is the default
// (unfolded, Terminal hidden). It sets the default file first, as
// loadSidePane does, to keep main.go short.
func (a *App) loadTaskPage() {
	if a.taskPageFile == "" {
		a.taskPageFile = defaultTaskPageFile()
	}
	a.taskPage = taskPagePrefs{}
	if a.taskPageFile == "" {
		return
	}
	if data, err := os.ReadFile(a.taskPageFile); err == nil {
		_ = json.Unmarshal(data, &a.taskPage)
	}
}

// saveTaskPage keeps the setup; a failed save only means the next start
// shows the default.
func (a *App) saveTaskPage() {
	if a.taskPageFile == "" {
		return
	}
	if !a.taskPage.HeaderFolded && !a.taskPage.ShowTerminal {
		_ = os.Remove(a.taskPageFile)
		return
	}
	data, _ := json.Marshal(a.taskPage)
	if err := os.MkdirAll(filepath.Dir(a.taskPageFile), 0o700); err != nil {
		return
	}
	tmp := a.taskPageFile + ".tmp"
	if err := os.WriteFile(tmp, append(data, '\n'), 0o600); err != nil {
		return
	}
	if err := os.Rename(tmp, a.taskPageFile); err != nil {
		_ = os.Remove(tmp)
	}
}

// taskHeader is the top of a task's page: a chevron that folds it, the
// title and its buttons, then the state line, the plan, notes and the
// question about who does such work. Folded it is the one line of title
// and buttons; what an action just answered (Terminal did not open, the
// reopen went on in a new conversation) and a question waiting still show.
func (a *App) taskHeader(c *ui.Context, snapshot appstate.Snapshot, id int64, task heyaapi.Task, listed bool) {
	p := kit.Colors(c.Theme().Dark)
	folded := a.taskPage.HeaderFolded
	pad := [2]float32{12, 10}
	if folded {
		pad = [2]float32{10, 10}
	}
	ui.Column(c).Padding(pad[0], 28, pad[1], 28).Gap(4).BorderWidth(0, 0, 1, 0).BorderColor(p.Line).Children(func() {
		ui.Row(c).Gap(10).AlignItems(ui.Center).Children(func() {
			a.taskHeaderFold(c, folded)
			title := task.Title
			if !listed {
				title = locales.TaskHeaderTask(int(id))
			}
			text := ui.Text(c, title).Bold().TextColor(p.InkStrong).Grow(1).Selectable()
			if folded {
				text.FontSize(kit.FontEmphasis).SingleLine()
			} else {
				text.FontSize(kit.FontSection).LineHeight(1.3)
			}
			computerTag(c, listedComputer(snapshot.Tasks, task), kit.FontCaption) // on another computer; small
			a.taskHeaderButtons(c, id, task, listed, len(snapshot.Queue.Task(id).Items),
				a.taskBoardShown(id, task.Children))
		})
		if !folded || task.Activity != nil && task.Activity.Kind == "you" && task.Activity.Why != "" {
			a.taskNowLine(c, task, p)
		}
		if !folded {
			ui.Row(c).FillWidth().Gap(10).AlignItems(ui.Center).Children(func() {
				if listed {
					a.taskMetaLine(c, taskMeta(a, id, task), task.Usage)
				}
				a.taskPlanChip(c, task)
			})
			if !a.dispatchUnsupported() {
				a.taskOrdersView(c, task)
			}
			a.taskPlanView(c, task) // its steps once opened and what runs after it
			a.childToParent(task)   // a child has no page of its own
		}
		a.taskHeaderNotes(c, id, task)
		if !a.dispatchUnsupported() {
			a.taskTeam(c, task, snapshot)
		}
	})
}

// taskHeaderFold is the chevron before the title: down when the block is
// open, right when folded to the title line.
func (a *App) taskHeaderFold(c *ui.Context, folded bool) {
	p := kit.Colors(c.Theme().Dark)
	label, chevron := locales.TaskHeaderFold(), "⌄"
	if folded {
		label, chevron = locales.TaskHeaderShow(), "›"
	}
	button := ui.ButtonBase(c).Label(label).Tooltip(label).Size(22, 22).Radius(kit.RadiusControl)
	if button.Hovered() {
		button.Background(p.Hover)
	}
	button.Children(func() {
		ui.Text(c, chevron).FontSize(kit.FontEmphasis).TextColor(p.Ink3).Margin(ui.Auto)
	})
	if button.Clicked() {
		a.taskPage.HeaderFolded = !folded
		a.saveTaskPage()
	}
}

// taskMeta is the state line's words: the same word as the task's row in
// the list, its number and how long ago it last moved.
func taskMeta(a *App, id int64, task heyaapi.Task) string {
	// heya's group is on the list's row, not the detail's.
	for _, row := range a.state.Snapshot().Tasks {
		if row.ID == id && row.Column != "" {
			task.Column = row.Column
		}
	}
	meta, _ := taskRowWord(task)
	// Same word as the row in the list: a give-up that left the task open still reads Error.
	if task.DisplayState == "error" {
		meta = locales.TaskHeaderError()
	} else if task.DirWait == nil && taskStillRunning(task) {
		meta = locales.TaskHeaderRunning()
	}
	meta += " · " + taskNumber(id)
	if age := a.relative(taskLastAt(task)); age != "" {
		meta += " · " + age
	}
	return meta
}

// taskNowLine is the one line under the title: what the task is doing
// now, as the server reads the same facts and rules as the list's columns.
// Nothing from an older heya.
func (a *App) taskNowLine(c *ui.Context, task heyaapi.Task, p kit.Palette) {
	text := taskNowText(task, a.now())
	if text == "" {
		return
	}
	if kind := task.Activity.Kind; kind == "working" || kind == "background" || kind == "child" || kind == "quiet" {
		c.After(time.Minute) // its elapsed time moves
	}
	if len(task.Activity.Actions) > 0 && task.Activity.Why != "" {
		ui.Column(c).FillWidth().Gap(4).Children(func() {
			ui.Text(c, text).FontSize(kit.FontCaption).TextColor(p.Ink2).MaxLines(2)
			ui.Row(c).Gap(6).Children(func() { a.taskNowActions(c, task) })
		})
		return
	}
	ui.Row(c).FillWidth().Gap(6).AlignItems(ui.Center).Children(func() {
		if task.Activity.Why == "" {
			ui.Text(c, locales.TaskNowLabel()).FontSize(kit.FontCaption).TextColor(p.Ink3).SingleLine()
		}
		line := ui.Text(c, text).FontSize(kit.FontCaption).TextColor(p.Ink2).Grow(1)
		if task.Activity.Reason != "undelivered" {
			line.SingleLine()
		}
		a.taskNowActions(c, task)
	})
}

func (a *App) taskNowActions(c *ui.Context, task heyaapi.Task) {
	activity := task.Activity
	if activity.Who == nil || activity.Who.ID <= 0 {
		return
	}
	who := *activity.Who
	prefix := "/api/tasks/" + strconv.FormatInt(who.ID, 10)
	for _, action := range activity.Actions {
		if action.Method == "client" && action.Path == prefix {
			if kit.CompactOutlineButton(c, action.Label).Clicked() {
				switch action.ID {
				case "copy-login":
					// The pre-negotiation daemon exposed this action only for Claude.
					command := "claude setup-token && heya claude-token set"
					if action.Body != nil && action.Body.Text != "" {
						command = action.Body.Text
					}
					c.WriteClipboard(command)
				case "terminal":
					dir := ""
					if who.ID == task.ID {
						dir = task.Dir
					}
					a.openTaskTerminal(who.ID, dir)
				case "new-task":
					if action.Body == nil {
						a.newTask()
					} else {
						skillsHost{a: a}.StartStarter(action.Body.Text)
					}
				case "reply-item":
					if who.ID != task.ID {
						a.selectTask(who.ID)
					}
					if action.MessageID != "" {
						reply := &heyaapi.TaskReply{Ref: action.MessageID, Kind: "report"}
						if action.Body != nil {
							reply.Text, reply.Quote = action.Body.Text, clipQuote(action.Body.Text)
						}
						a.taskReplying[who.ID] = reply
					}
					a.focusTaskReply = true
				}
			}
			continue
		}
		endpoint, ok := strings.CutPrefix(action.Path, prefix+"/")
		if action.Method == "open" && action.Path == prefix && who.ID != task.ID {
			if kit.CompactOutlineButton(c, taskNowActionLabel(action)).Clicked() {
				a.openChildRecord(task.ID, heyaapi.TaskChild{ID: who.ID, Title: who.Title, Column: "you", Reason: activity.Reason})
			}
			continue
		}
		if (action.ID == "resend" || action.ID == "withdraw") && action.MessageID != "" {
			if kit.CompactOutlineButton(c, action.Label).Disabled(a.withdrawing).Clicked() {
				a.taskDeliveryAction(task.ID, who.ID, action)
			}
			continue
		}
		if !ok || action.Method != "POST" {
			continue
		}
		var words string
		switch endpoint {
		case "messages":
			if action.Body == nil || action.Body.Text == "" {
				continue
			}
			words = action.Body.Text
		case "close", "interrupt":
		default:
			continue
		}
		label := taskNowActionLabel(action)
		if endpoint == "close" {
			label = locales.TaskNowCloseTarget(int(who.ID))
		}
		if kit.CompactOutlineButton(c, label).Disabled(a.taskNowBusy[who.ID]).Clicked() {
			if endpoint == "close" {
				queued := len(a.state.Snapshot().Queue.Task(who.ID).Items)
				a.confirmTaskClose(task.ID, who.ID, queued, locales.TaskNowCloseQuestion(int(who.ID), who.Title))
				continue
			}
			if a.taskNowBusy == nil {
				a.taskNowBusy = make(map[int64]bool)
			}
			a.taskNowBusy[who.ID] = true
			ctx := a.context()
			a.run(func() {
				_ = a.state.ActOnTask(ctx, task.ID, who.ID, endpoint, words)
				a.uiUpdate(func() { delete(a.taskNowBusy, who.ID) })
			})
		}
	}
}

func taskNowActionLabel(action heyaapi.TaskActivityAction) string {
	switch action.ID {
	case "retry":
		return locales.CommonRetry()
	case "progress":
		return locales.TaskNowProgressAction()
	case "interrupt":
		return locales.ComposerInterrupt()
	case "close":
		return locales.TaskNowCloseAction()
	case "look":
		return locales.TaskNowLookAction()
	case "continue":
		return locales.CommonContinue()
	default:
		return action.Label
	}
}

// taskNowText is what the now line says: 做完了 / Heya 在做：步骤 / 后台在跑：什么 · 多久 /
// 在等 #子任务（它此刻一句） / 轮到你：几张卡或要你定 / 多久没动静 / 在等别的.
func taskNowText(task heyaapi.Task, now time.Time) string {
	a := task.Activity
	if a == nil {
		return ""
	}
	switch a.Kind {
	case "done":
		return locales.TaskNowDone()
	case "working":
		if a.Step != "" {
			return locales.TaskNowWorking(a.Step)
		}
		return locales.TaskNowWorkingNoStep()
	case "background":
		return locales.TaskNowBackground(a.Label, spanText(now.UnixMilli()-a.StartedAt))
	case "child":
		if state := childNowState(a, now); state != "" {
			return locales.TaskNowChild(int(a.ID), state)
		}
		return locales.TaskNowChildNoState(int(a.ID))
	case "you":
		if a.Why != "" {
			return locales.TaskNowYouWhy(a.Why)
		}
		if a.Cards > 0 {
			return locales.TaskNowYouCards(a.Cards)
		}
		if a.Decide {
			return locales.TaskNowYouDecide()
		}
		if a.Reason == "do" {
			return locales.TaskNowYouDo()
		}
		return locales.TaskNowYou()
	case "quiet":
		if a.MoreChildren > 0 && a.Why != "" {
			return locales.TaskNowYouWhy(a.Why)
		}
		minutes := a.Minutes
		if a.Since > 0 {
			minutes = int(max(0, now.UnixMilli()-a.Since) / 60_000)
		}
		age := quietAge(minutes)
		if a.Since > 0 && a.Who != nil {
			why := locales.TaskNowStuck(age)
			if a.Reason == "long-command" {
				why = locales.TaskNowCommandStuck(age)
			}
			if a.Who.ID != task.ID {
				why = locales.TaskNowSubtaskWhy(int(a.Who.ID), why)
			}
			return locales.TaskNowYouWhy(why)
		}
		if a.Stuck {
			return locales.TaskNowStuck(age)
		}
		// Under 15 minutes nothing is running and it is not done: it stopped, it is not "Heya 在做".
		if a.Minutes < 15 {
			return locales.TaskNowStopped(age)
		}
		return locales.TaskNowQuiet(age)
	case "waiting":
		return locales.TaskNowWaiting()
	}
	return ""
}

// childNowState is what the child a task waits on does now, in the same words
// its card uses: what it left running, else the step it is on.
func childNowState(a *heyaapi.TaskActivity, now time.Time) string {
	if len(a.Background) > 0 {
		b := a.Background[0]
		return locales.TaskNowBackground(b.Label, spanText(now.UnixMilli()-b.StartedAt))
	}
	if a.Step != "" {
		return locales.TaskNowChildStep(a.Step)
	}
	return ""
}

// quietAge writes how long nothing moved: minutes, then whole hours from an
// hour ( review's card words).
func quietAge(minutes int) string {
	if minutes >= 60 {
		hours, rest := minutes/60, minutes%60
		if rest == 0 {
			return locales.FormatHours(hours)
		}
		return locales.FormatHoursMinutes(hours, rest)
	}
	return locales.FormatMinutesLong(minutes)
}

// spanText is how long background work has run, in the words quietAge uses
//: seconds under a minute, then 分钟, then hours.
func spanText(ms int64) string {
	if ms < 60_000 {
		return elapsedText(ms)
	}
	return quietAge(int(ms / 60_000))
}

// taskMoving says whether a task is at work now: the server's own moving
// fact, a turn under way or something it left running, whatever the now line says.
// Its plan's first unticked step shows 进行中 then.
func taskMoving(task heyaapi.Task) bool {
	return task.Activity != nil && task.Activity.Moving != nil && *task.Activity.Moving
}

// childMoving says whether a subtask is at work, by the server's moving for its
// card. Missing activity does not invent current work.
func childMoving(child heyaapi.TaskChild) bool {
	return child.Moving != nil && *child.Moving
}

// taskPageSettings is Settings → 主题 → 任务页: whether the task page shows
// Open in Terminal.
func (a *App) taskPageSettings(c *ui.Context) {
	p := kit.Colors(c.Theme().Dark)
	seatSection(c, locales.TaskHeaderPage(), locales.TaskHeaderPageNote(), func() {
		ui.Row(c).Gap(12).Padding(14).FillWidth().AlignItems(ui.Center).Children(func() {
			ui.Column(c).Grow(1).Gap(3).Children(func() {
				ui.Text(c, locales.TaskHeaderTerminal()).FontSize(kit.FontBody).TextColor(p.Ink)
				ui.Text(c, locales.TaskHeaderTerminalNote()).FontSize(kit.FontCaption).TextColor(p.Ink2)
			})
			on := a.taskPage.ShowTerminal
			ui.Switch(c, &on).Label(locales.TaskHeaderTerminalLabel()).OnChange(func() {
				a.taskPage.ShowTerminal = on
				a.saveTaskPage()
				a.invalidateWindows()
			})
		})
		kit.NavRule(c)
		a.assistantNameSection(c)
	})
}

func (a *App) taskDeliveryAction(page, target int64, action heyaapi.TaskActivityAction) {
	draft, editor := a.taskDraft(target), a.taskDraft(page)

	if action.Path == "/api/outbox/resolve" && action.Method == "POST" {
		if action.ID == "withdraw" {
			a.withdrawToDraft(draft, editor, func(ctx context.Context) (heyaapi.Withdrawn, error) {
				return a.state.ResolveForwarded(ctx, action.MessageID, "drop")
			})
		} else {
			ctx := a.context()
			delete(a.queueNotes, editor)
			a.run(func() {
				if _, err := a.state.ResolveForwarded(ctx, action.MessageID, "retry"); err != nil {
					a.uiUpdate(func() { a.setQueueNote(editor, err.Error()) })
				}
			})
		}
		return
	}
	id, err := strconv.ParseInt(action.MessageID, 10, 64)
	if err != nil || id <= 0 {
		return
	}
	path := "/api/queue/" + strconv.FormatInt(id, 10)
	if action.ID == "withdraw" && action.Method == "DELETE" && action.Path == path {
		a.withdrawQueued(id, draft, editor)
	} else if action.ID == "resend" && action.Method == "POST" && action.Path == path+"/now" {
		a.sendQueuedNow(id, editor)
	}
}
