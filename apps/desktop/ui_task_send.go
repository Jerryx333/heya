package main

// The owner's words on their way to a task: sent from the box, shown under
// the page until it has them, put back or retried when they fail, and the
// report they answer.

import (
	"heya/apps/desktop/locales"
	"strings"
	"time"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"

	"github.com/egoist/mygo/ui"
)

// sentMessage is what a message to a task took off its box: its
// attachments and the report it answers.
type sentMessage struct {
	attachments []attachItem
	reply       *heyaapi.TaskReply
}

// sendTaskMessage sends words to a task; reply is the report the box
// answers, or nil. The words leave the box at once and wait at the end of
// the timeline while they go;
// if they fail, Put back returns them. Words that cannot go stay in the box.
func (a *App) sendTaskMessage(id int64, text string, attachments []string, reply *heyaapi.TaskReply, source string) {
	clientID, err := a.state.BeginTaskReply(id, text, replyRef(reply), replySelection(reply), source, attachments...)
	if err != nil {
		a.taskSendErr[id] = err.Error()
		return
	}
	delete(a.taskSendErr, id)
	sent := sentMessage{reply: reply}
	if draft := a.taskDrafts[id]; draft != nil {
		if strings.TrimSpace(*draft) == strings.TrimSpace(text) {
			*draft = ""
		}
		sent.attachments = a.attachFor(draft).take(attachments)
	}
	a.taskSent[clientID] = sent
	if snapshot := a.state.Snapshot(); snapshot.TaskID == id && snapshot.Task != nil && len(snapshot.Task.Timeline) > 0 {
		a.taskAnswered[id] = snapshot.Task.Timeline[len(snapshot.Task.Timeline)-1].At
	}
	a.repliedTo(id, reply)
	// Said in a child's record over the page: the record goes to its
	// end, the page under it stays where it was read.
	if a.child.fullOpen && a.child.full == id {
		a.child.list.ScrollToEnd()
	} else {
		a.taskList.ScrollToEnd()
	}
	ctx := a.context()
	a.run(func() {
		if a.state.DeliverTaskMessage(ctx, clientID) == nil {
			a.uiUpdate(func() { delete(a.taskSent, clientID) })
		}
	})
}

// putBackTaskMessage returns words that failed to the box, with their
// attachments and the report they answered. A box with words keeps them:
// the owner sends or clears it first.
func (a *App) putBackTaskMessage(id int64, clientID string) {
	draft := a.taskDrafts[id]
	if draft == nil || strings.TrimSpace(*draft) != "" {
		return
	}
	message, ok := a.state.DiscardTaskMessage(clientID)
	if !ok {
		return
	}
	sent := a.taskSent[clientID]
	delete(a.taskSent, clientID)
	*draft = message.Text
	a.attachFor(draft).putBack(sent.attachments)
	if sent.reply != nil {
		a.taskReplying[id] = sent.reply
	}
}

// taskMessageRow is the owner's words between the box and the task's page.
func (a *App) taskMessageRow(c *ui.Context, id int64, message appstate.TaskMessage) {
	p := kit.Colors(c.Theme().Dark)
	status := locales.TaskSendSending()
	switch {
	case message.Error != "":
		status = locales.TaskSendNotSent()
	case message.Sent:
		status = locales.TaskSendSent()
	case a.quietly(c, "task:"+message.ClientID):
		status = ""
	}
	if n := len(message.Attachments); n > 0 && status == "" {
		status = locales.TaskSendAttachments(n)
	} else if n > 0 {
		status += " · " + locales.TaskSendAttachments(n)
	}
	ui.Column(c).Gap(6).Children(func() {
		a.sessionBubble(c, clockText(message.At), status, "", message.Text, func() {})
		if message.Error == "" {
			return
		}
		ui.Row(c).Gap(8).AlignItems(ui.Center).Justify(ui.End).Children(func() {
			ui.Text(c, message.Error).FontSize(kit.FontBody).TextColor(p.Danger).Shrink(1)
			boxFree := a.taskDrafts[id] == nil || strings.TrimSpace(*a.taskDrafts[id]) == ""
			if kit.CompactOutlineButton(c, locales.TaskSendPutBack()).Tooltip(locales.TaskSendPutBackTip()).Disabled(!boxFree).Clicked() {
				a.putBackTaskMessage(id, message.ClientID)
			}
			// One message to a task at a time, so it takes them in order.
			if kit.CompactOutlineButton(c, locales.TaskSendRetry()).Disabled(a.state.TaskSending(id)).Clicked() {
				a.retryTaskMessage(message.ClientID)
			}
		})
	})
}

// shownOnPage reports whether the task's page or its queue already has
// words that are still kept as sent: they show once, not twice. The queue
// knows them by clientId; the timeline by the same words said just then.
func shownOnPage(message appstate.TaskMessage, detail *heyaapi.TaskDetail, queue heyaapi.QueueView) bool {
	if !message.Sent {
		return false
	}
	for _, item := range queue.Items {
		if item.ClientID != "" && strings.TrimPrefix(item.ClientID, "app:") == message.ClientID {
			return true
		}
	}
	text := strings.TrimSpace(message.Text)
	if text == "" {
		return false
	}
	for _, entry := range detail.Timeline {
		if entry.Kind == "owner" && entry.At >= message.At-5_000 && strings.TrimSpace(entry.Text) == text {
			return true
		}
	}
	return false
}

// repliedTo takes the reply off the box once words answering it went in.
func (a *App) repliedTo(id int64, reply *heyaapi.TaskReply) {
	if current := a.taskReplying[id]; reply != nil && current != nil && *current == *reply {
		delete(a.taskReplying, id)
	}
}

func replyRef(reply *heyaapi.TaskReply) string {
	if reply == nil {
		return ""
	}
	return reply.Ref
}

func replySelection(reply *heyaapi.TaskReply) string {
	if reply == nil {
		return ""
	}
	return reply.Quote
}

// clipQuote keeps a selection to answer within the 2000 characters heya
// takes.
func clipQuote(quote string) string {
	quote = strings.TrimSpace(quote)
	if runes := []rune(quote); len(runes) > 2000 {
		return strings.TrimSpace(string(runes[:2000]))
	}
	return quote
}

// replyBoxLine says over the box which one the words will answer.
func replyBoxLine(reply *heyaapi.TaskReply) string {
	what := "report"
	if strings.HasPrefix(reply.Ref, "review:") {
		what = "heya"
	}
	line := locales.TaskSendReply(what)
	if reply.Quote != "" {
		line = locales.TaskSendReplyPart(what)
	}
	if at := clockText(reply.At); reply.At > 0 && at != "" {
		line += " · " + at
	}
	if text := replyWords(reply); text != "" {
		line += locales.CommonLabelSeparator() + text
	}
	return line
}

// replyEntryLine is the start of what the owner's words answered, or only
// that it was a report once it left the page.
func replyEntryLine(reply *heyaapi.TaskReply) string {
	text := replyWords(reply)
	if text == "" {
		if strings.HasPrefix(reply.Ref, "review:") {
			return locales.TaskSendEarlierHeya()
		}
		return locales.TaskSendEarlierReport()
	}
	if at := clockText(reply.At); reply.At > 0 && at != "" {
		return at + " " + text
	}
	return text
}

// replyWords is what the owner answered on one line: the part selected, or
// the start of the report.
func replyWords(reply *heyaapi.TaskReply) string {
	if reply.Quote != "" {
		return "“" + strings.Join(strings.Fields(reply.Quote), " ") + "”"
	}
	return reply.Text
}

func (a *App) retryTaskMessage(clientID string) {
	ctx := a.context()
	a.run(func() {
		if a.state.RetryTaskMessage(ctx, clientID) == nil {
			a.uiUpdate(func() { delete(a.taskSent, clientID) })
		}
	})
}

// quietSend is how long words on their way look sent before Sending… shows.
// From home the link to heya mostly answers within a tenth of a second and
// now and then takes a second:
// a label flashing for that is the loading the owner sees, so only a send
// slower than this says so.
const quietSend = 1500 * time.Millisecond

// quietly reports whether the send known by key is young enough to show no
// Sending… yet, and asks for a frame when it stops being.
func (a *App) quietly(c *ui.Context, key string) bool {
	now := c.Now()
	first, ok := a.sendSeen[key]
	if !ok {
		first = now
		a.sendSeen[key] = now
	}
	// The marks only grow: drop those long past, their sends are long done.
	if len(a.sendSeen) > 64 {
		for k, at := range a.sendSeen {
			if now.Sub(at) > time.Hour {
				delete(a.sendSeen, k)
			}
		}
	}
	left := quietSend - now.Sub(first)
	if left <= 0 {
		return false
	}
	c.After(left)
	return true
}

// taskSendQuiet reports whether every message on its way to task id is
// still young, so the box's button keeps its label.
func (a *App) taskSendQuiet(c *ui.Context, id int64) bool {
	for _, message := range a.state.TaskMessages(id) {
		if message.Sending && !a.quietly(c, "task:"+message.ClientID) {
			return false
		}
	}
	return true
}

// timelineEntry is one entry of a task's timeline, as a chat (// 「改成左右对话，我自己的发言在右边」): the owner's words on the right in
// the main chat's bubble, under their time and where they stand; what the
// task and heya said on the left, under who said it and when. A report or
// heya's word on it shows the replies it offers under it (replyButtons).
//
// answer, when set, puts Reply on a report's context menu: the box then
// answers that one, or the part of it selected.
func (a *App) timelineEntry(c *ui.Context, id int64, key string, entry heyaapi.TaskTimelineEntry, took int64, offer *replyOffer, answer func(quote string)) {
	p := kit.Colors(c.Theme().Dark)
	state := func() {
		if word, tip, accent := entryState(entry.Status); word != "" {
			line, color, fill := p.Line, p.Ink2, ui.Color{}
			if accent {
				line, color, fill = p.AccentLine, p.Accent, p.AccentSoft
			}
			kit.TagText(c, word, color, fill, line).Bold().Tooltip(tip)
		}
	}
	if entry.Kind == "heya" && entry.Note != "" {
		a.heyaNoteLine(c, key, entry)
		return
	}
	if entry.Kind == "owner" {
		ui.Row(c).Justify(ui.End).Padding(timelinePadding(entry.Kind)).Children(func() {
			ui.Column(c).Gap(3).MaxWidth(520).AlignItems(ui.End).Children(func() {
				ui.Row(c).Gap(6).AlignItems(ui.Center).Children(func() {
					state()
					ui.Text(c, clockText(entry.At)).Font("monospace").FontSize(kit.FontCaption).TextColor(p.Ink2)
				})
				if reply := entry.Reply; reply != nil {
					// What they answer, muted over the bubble; a click goes back to it.
					link := ui.ButtonBase(c).Padding(0, 0, 0, 8).BorderColor(p.Line).BorderStartWidth(2).Cursor(ui.CursorPointer).Tooltip(locales.TasksReplyReport())
					link.Children(func() {
						ui.Text(c, "↩ "+replyEntryLine(reply)).FontSize(kit.FontBody).TextColor(p.Ink2).SingleLine()
					})
					if link.Clicked() {
						a.taskJump = reply.Ref
					}
				}
				a.ownerBubble(c, key, withAttachments(entry.Text, 0, entry.Files), p, entry.Attachments)
			})
		})
		return
	}
	ui.Column(c).Gap(5).Padding(timelinePadding(entry.Kind)).Children(func() {
		ui.Row(c).Gap(6).AlignItems(ui.Center).Children(func() {
			ui.Text(c, timelineLabel(entry.Kind)).FontSize(kit.FontCaption).TextColor(p.Ink2)
			state()
			if took > 0 {
				ui.Text(c, locales.TasksTook(tookText(took))).FontSize(kit.FontCaption).TextColor(p.Ink3).SingleLine()
			}
			ui.Text(c, clockText(entry.At)).Font("monospace").FontSize(kit.FontCaption).TextColor(p.Ink3)
		})
		switch entry.Kind {
		case "report", "review":
			entry.Text = handoffDisplayText(entry.Text)
			words := func() { a.markdownView(c, entry.Text, true) }
			if answer != nil {
				a.replyBlock(c, key, ui.Column(c).FillWidth(), entry.Text, answer, words)
			} else {
				a.textBlock(c, key, ui.Column(c).FillWidth(), entry.Text, words)
			}
			// The pictures a report names by path, under its words.
			a.reportImages(c, entry.Attachments)
			a.reportOutputs(c, id, entry)
			replyButtons(c, entry.Text, offer)
			a.handoffButton(c, id, entry)
			a.screenButton(c, id, entry)
			a.startExitButtons(c, id, entry)
		default:
			a.textBlock(c, key, ui.Column(c).FillWidth(), entry.Text, func() {
				ui.Text(c, entry.Text).FontSize(kit.FontBody).TextColor(p.Ink).LineHeight(1.4).Pretty()
			})
			a.attachmentImages(c, entry.Attachments)
		}
	})
}

// heyaNoteLine is what heya added to the task after its start, a quiet line
// like the chat's system lines rather than a message (// 「按你的建议做」): what it added or the new dispatch, whole, and when the
// owner said it in the main chat, which jumps there.
func (a *App) heyaNoteLine(c *ui.Context, key string, entry heyaapi.TaskTimelineEntry) {
	p := kit.Colors(c.Theme().Dark)
	ui.Row(c).Gap(8).AlignItems(ui.Start).FillWidth().Padding(2, timelinePadding(entry.Kind)).Children(func() {
		a.textBlock(c, key, ui.Column(c).Grow(1).Shrink(1), heyaNoteText(entry), func() {
			ui.Text(c, heyaNoteText(entry)).FontSize(kit.FontBody).TextColor(p.Ink2).LineHeight(1.4).Pretty()
		})
		if cause := causeText(entry.Cause); cause != "" {
			link := ui.ButtonBase(c).Shrink(0).Padding(0, 2).Radius(4).Cursor(ui.CursorPointer).Tooltip(locales.TasksShowChat())
			link.Children(func() {
				ui.Text(c, cause).FontSize(kit.FontCaption).TextColor(p.Ink2).Underline().SingleLine()
			})
			if link.Clicked() {
				a.showChatEvent(entry.Cause.EventID)
			}
		}
		ui.Text(c, clockText(entry.At)).Font("monospace").FontSize(kit.FontCaption).TextColor(p.Ink3).Shrink(0).Padding(1, 0, 0, 0)
	})
}

// heyaNoteText is the words of heya's note line: what it added, or the
// dispatch it changed to.
func heyaNoteText(entry heyaapi.TaskTimelineEntry) string {
	text := strings.TrimSpace(entry.Text)
	if entry.Note == "auto-continue" || entry.Note == "auto-continue-cancelled" {
		return text
	}
	if entry.Note == "allow" {
		return locales.TasksRolesNote(text)
	}
	return locales.TasksAddedNote(text)
}

// causeText says when the owner said what heya acted on, in the main chat;
// no cause, nothing.
func causeText(cause *heyaapi.TimelineCause) string {
	if cause == nil || cause.EventID == 0 {
		return ""
	}
	if at := clockText(cause.At); at != "" {
		return locales.TasksCauseAt(at)
	}
	return locales.TasksCause()
}

// adviceButton is the button under a report that leaves the owner something
// to decide, right where the recommendation is; it sends suggestReply (// 「有建议的时候，就给我个按钮，点击直接回复你给我的建议」).
func adviceButton() string { return locales.TasksAdvice() }

// askedToDecide is a task waiting on the owner after a report with something
// to decide: the report is the timeline's last entry, the task is idle and
// nothing of the owner's waits to go in.
func askedToDecide(detail *heyaapi.TaskDetail, queued int) bool {
	if detail == nil || detail.Task.Status != "idle" || len(detail.Timeline) == 0 || queued > 0 {
		return false
	}
	last := detail.Timeline[len(detail.Timeline)-1]
	if last.Kind != "report" && last.Kind != "review" {
		return false
	}
	// Only the server reads the words: advice is its「要你定：」 line.
	return detail.Task.Advice
}

// answered reports whether the owner's words left the box after the entry
// the page ends with: the button under that report leaves on its click, not
// when the page next has the words or the task's answer (// 「按钮过了很久才没」). Words that failed went nowhere, so it is back.
func (a *App) answered(id int64, detail *heyaapi.TaskDetail) bool {
	at, ok := a.taskAnswered[id]
	if !ok || len(detail.Timeline) == 0 || detail.Timeline[len(detail.Timeline)-1].At != at {
		return false
	}
	for _, message := range a.state.TaskMessages(id) {
		if message.Error != "" {
			return false
		}
	}
	return true
}

// timelinePadding gives a report a touch more room than the two kinds that
// speak in passing.
func timelinePadding(kind string) float32 {
	if kind == "report" || kind == "review" {
		return 8
	}
	return 5
}

// entryState says where words to the task stand, beside who said them: what
// the turn works on now (its step is under the timeline), what was cut short,
// or what has not gone in and is not in the queue bar either; words the task
// answered say nothing.
func entryState(status string) (word, tip string, accent bool) {
	switch status {
	case "sending", "sent":
		return locales.TasksWorking(), locales.TasksWorkingTip(), true
	case "interrupted", "uncertain":
		return locales.TasksInterrupted(), locales.TasksInterruptedTip(), false
	case "queued":
		return locales.TasksQueued(), locales.TasksQueuedTip(), false
	}
	return "", "", false
}
