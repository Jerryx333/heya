package main

import (
	"fmt"
	"heya/apps/desktop/locales"
	"slices"
	"strings"
	"time"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
)

// chatKind is how one row of the chat reads: a day, text on the page, the
// owner's bubble, a quiet system line, a card to jump to, a message of this
// App that the stream has not echoed yet, or a block of lines about tasks.
type chatKind int

const (
	chatDay chatKind = iota
	chatHeya
	chatOwner
	chatSystem
	chatCard
	chatOutgoing
	chatTaskReply // a line of a chatTasks block
	chatTasks
)

// chatRow is one row, with the event or local message behind it.
type chatRow struct {
	kind  chatKind
	key   any
	label string
	event heyaapi.Event
	out   appstate.Outgoing
	tasks []int64   // chatTaskReply: the tasks the line is about
	items []chatRow // chatTasks: its lines
}

// chatPane is the main chat in the right column: the conversation as the
// history page and the stream gave it, its cards answered in place, the
// current round under it, and the box.
func (a *App) chatPane(c *ui.Context, snapshot appstate.Snapshot) {
	rows := a.chatRows(snapshot)
	p := kit.Colors(c.Theme().Dark)
	// What heya said since the owner last spoke offers the replies written
	// for the owner while no round runs; a click is a message from the box
	//.
	offerFrom := 0
	for i, row := range rows {
		command := row.kind == chatSystem && row.event.Kind == "in" && row.event.Handled == "command"
		if row.kind == chatOwner || row.kind == chatOutgoing || command {
			offerFrom = i + 1
		}
	}
	var offer *replyOffer
	if !snapshot.Progress.Running() {
		offer = &replyOffer{send: func(text string) { a.chatSend(text, nil) }}
	}
	var pics []galleryPic
	for _, row := range rows {
		if row.kind == chatOwner || row.kind == chatHeya {
			pics = messagePics(pics, row.event.Attachments)
		}
	}
	a.chatList.Key = func(i int) any { return rows[i].key }
	a.chatList.FollowEnd = true
	a.chatList.FollowAnimation = &ui.Smooth
	a.chatBar(c, snapshot)
	list := ui.List(c, &a.chatList, len(rows), func(i int) {
		rowOffer := offer
		if i < offerFrom {
			rowOffer = nil
		}
		a.gallery = pics
		a.chatRowView(c, rows[i], snapshot, rowOffer)
		a.gallery = nil
	}).Grow(1).Padding(14, 28).Gap(10)
	list.Children(func() {
		switch {
		case len(rows) > 0:
		case !snapshot.HistoryLoaded:
			a.skeleton(c, kit.SkeletonTimeline, locales.ChatLoading())
		default:
			ui.Text(c, locales.ChatEmpty()).FontSize(kit.FontBody).TextColor(p.Ink2).Margin(ui.Auto).Padding(2, 2)
		}
	})
	// A card, or a message a task's note jumps to; the history may still be
	// on its way when the chat opens for it.
	if a.scrollCard != 0 {
		found := false
		for i, row := range rows {
			if row.kind != chatDay && row.event.ID == a.scrollCard {
				a.chatList.ScrollTo(i, ui.Center)
				found = true
				break
			}
		}
		if found || snapshot.HistoryLoaded {
			a.scrollCard = 0
		}
	}
	// The ring goes when its moment is over, though nothing else redraws.
	if a.focusEventID != 0 {
		if wait := a.focusUntil.Sub(a.now()); wait > 0 {
			c.After(wait + 10*time.Millisecond)
		}
	}
	a.chatFooter(c, snapshot)
	// A running round says how long it has been at it, so the window redraws
	// when that reads differently: each second in its first minute, then
	// each minute.
	if progress := snapshot.Progress; progress.Running() && progress.StartedAt > 0 {
		c.After(elapsedNext(a.now().UnixMilli() - progress.StartedAt))
	}
}

func (a *App) chatBar(c *ui.Context, snapshot appstate.Snapshot) {
	p := kit.Colors(c.Theme().Dark)
	ui.Column(c).Padding(20, 28, 14, 28).Gap(6).BorderWidth(0, 0, 1, 0).BorderColor(p.Line).Children(func() {
		ui.Row(c).Gap(10).AlignItems(ui.Center).Children(func() {
			ui.Text(c, locales.ChatHistory()).FontSize(kit.FontTitle).Bold().TextColor(p.InkStrong).Grow(1)
			if snapshot.HistoryError != "" {
				ui.Text(c, snapshot.HistoryError).FontSize(kit.FontCaption).TextColor(p.Danger).MaxWidth(280).SingleLine()
				if kit.CompactOutlineButton(c, locales.ChatRetry()).Clicked() {
					a.loadHistory(false)
				}
			} else if snapshot.HasOlder {
				if kit.AccentTextButton(c, locales.ChatEarlier()).Clicked() {
					a.loadHistory(true)
				}
			}
		})
		ui.Text(c, connectionWord(snapshot)).FontSize(kit.FontBody).TextColor(p.Ink2)
	})
}

// chatRows are the rows in display order: events oldest first, the owner's
// messages that have no event yet after them, and a label before the first
// row of each day.
func (a *App) chatRows(snapshot appstate.Snapshot) []chatRow {
	now := a.now()
	outcomes := decisionOutcomes(snapshot.Events)
	// A queued message the owner took back leaves the chat with it.
	withdrawn := map[int64]bool{}
	// Each task's newest reply line, the only one it keeps in the chat.
	lastReply := map[int64]int64{}
	for _, event := range snapshot.Events {
		if event.Kind == "withdrawn" && event.EventID > 0 {
			withdrawn[event.EventID] = true
		}
		if event.Kind == "out" {
			for _, task := range event.Tasks {
				lastReply[task] = event.ID
			}
		}
	}
	rows := make([]chatRow, 0, len(snapshot.Events)+len(snapshot.Outgoing)+4)
	day := ""
	addDay := func(ms int64) {
		if ms <= 0 {
			return
		}
		label := a.dayLabel(ms, now)
		if label == day {
			return
		}
		day = label
		rows = append(rows, chatRow{kind: chatDay, key: "day-" + label, label: label})
	}
	for _, event := range snapshot.Events {
		if !chatShows(event) || withdrawn[event.ID] {
			continue
		}
		if event.Kind == "out" && len(event.Tasks) > 0 {
			if event.Tasks = latestReplies(event, lastReply); len(event.Tasks) == 0 {
				continue
			}
		}
		addDay(event.CreatedAt)
		switch {
		case event.Kind == "session":
			rows = append(rows, chatRow{kind: chatSystem, key: event.ID, event: event, label: sessionLine(event)})
		case event.Kind == "in" && event.Handled == "command":
			rows = append(rows, chatRow{kind: chatSystem, key: event.ID, event: event, label: commandText(event)})
		case event.Kind == "in" && event.Via == "schedule":
			rows = append(rows, chatRow{kind: chatSystem, key: event.ID, event: event, label: scheduleLine(event)})
		case event.Kind == "in":
			rows = append(rows, chatRow{kind: chatOwner, key: event.ID, event: event})
		case event.Kind == "out" && len(event.Tasks) > 0:
			// heya's reply to task reports is read in the task;
			// the chat keeps what it says about each, and lines in a row are one block.
			for _, line := range taskReplyRows(event, snapshot.Tasks) {
				if n := len(rows); n > 0 && rows[n-1].kind == chatTasks {
					rows[n-1].items = append(rows[n-1].items, line)
				} else {
					rows = append(rows, chatRow{kind: chatTasks, key: fmt.Sprintf("tasks/%v", line.key), items: []chatRow{line}})
				}
			}
		case chatIsCard(event):
			rows = append(rows, chatRow{kind: chatCard, key: event.ID, event: event, label: cardOutcome(event, outcomes)})
		default:
			rows = append(rows, chatRow{kind: chatHeya, key: event.ID, event: event})
		}
	}
	for _, message := range snapshot.Outgoing {
		addDay(message.At)
		rows = append(rows, chatRow{kind: chatOutgoing, key: "out-" + message.ClientID, out: message})
	}
	return rows
}

// chatIsCard is an approval or question the left column can answer. The chat
// shows it as one line with a jump, never as a second set of buttons.
func chatIsCard(event heyaapi.Event) bool {
	if event.Kind != "out" {
		return false
	}
	switch event.Type {
	case "approval":
		return event.Approval != nil
	case "question":
		return event.Question != nil
	}
	return false
}

// chatRowView draws one row; offer, when set, lets heya's reply offer the
// replies written in it.
func (a *App) chatRowView(c *ui.Context, row chatRow, snapshot appstate.Snapshot, offer *replyOffer) {
	p := kit.Colors(c.Theme().Dark)
	switch row.kind {
	case chatDay:
		ui.Row(c).FillWidth().Justify(ui.Center).Padding(8, 0, 0, 0).Children(func() {
			ui.Text(c, row.label).FontSize(kit.FontCaption).TextColor(p.Ink2)
		})
	case chatSystem:
		a.systemLine(c, row.label, clockText(row.event.CreatedAt))
	case chatOwner:
		if a.focusEventID != 0 && a.focusEventID == row.event.ID {
			p.Line = p.Accent // the ring of a message jumped to
		}
		a.ownerRow(c, fmt.Sprintf("chat/%v", row.key), chatTags(row.event), withAttachments(row.event.Text, 0, row.event.Files), clockText(row.event.CreatedAt), "", p, row.event.Attachments...)
	case chatOutgoing:
		status := locales.ChatSending()
		if row.out.Failed {
			status = locales.ChatSendFailed(row.out.Error)
		} else if row.out.Held {
			status = locales.ChatHeld()
		} else if !row.out.Sending {
			status = ""
		}
		a.ownerRow(c, fmt.Sprintf("chat/%v", row.key), nil, withAttachments(row.out.Text, 0, nil, len(row.out.Attachments)), clockText(row.out.At), status, p)
		if row.out.Failed {
			ui.Row(c).Gap(8).Justify(ui.End).Children(func() {
				if kit.CompactOutlineButton(c, locales.CommonRetry()).Clicked() {
					a.retryChat(row.out.ClientID)
				}
				if kit.CompactOutlineButton(c, locales.ChatDelete()).TextColor(kit.Colors(c.Theme().Dark).Danger).Clicked() { // red, as every 删除
					a.state.Discard(row.out.ClientID)
				}
			})
		}
	case chatCard:
		a.cardRow(c, row.event, row.label, snapshot)
	case chatTasks:
		a.taskBlock(c, row.items)
	default:
		// A reply jumped to rings as the owner's words do, in a soft band.
		ringed(ui.Column(c).FillWidth(), p, a.focusEventID != 0 && a.focusEventID == row.event.ID).Children(func() {
			a.heyaRow(c, row.event, offer)
		})
	}
}

// systemLine is a quiet centred line: a command, a new session, a scheduled
// job's run, or a card that was settled.
func (a *App) systemLine(c *ui.Context, text, at string) {
	p := kit.Colors(c.Theme().Dark)
	ui.Row(c).Gap(6).AlignItems(ui.Center).Justify(ui.Center).Padding(4, 0).Children(func() {
		ui.Text(c, text).FontSize(kit.FontBody).TextColor(p.Ink2).SingleLine().MaxWidth(600)
		if at != "" {
			ui.Text(c, at).Font("monospace").FontSize(kit.FontCaption).TextColor(p.Ink3)
		}
	})
}

// heyaRow is what heya said: Markdown straight on the page under its time and
// how long its turn took, and its images. Where it was sent is left out: nearly all of it goes to the
// owner's channel, and a tag on each was noise.
// A long reply to scheduled jobs shows its start until opened.
// The replies it offers are buttons under it, from the whole text even while folded.
func (a *App) heyaRow(c *ui.Context, event heyaapi.Event, offer *replyOffer) {
	p := kit.Colors(c.Theme().Dark)
	key := fmt.Sprintf("reply/%d", event.ID)
	text, folded := event.Text, event.Excerpt != "" && !a.previewOpen[key]
	if folded {
		text = event.Excerpt
	}
	ui.Column(c).Gap(4).Children(func() {
		ui.Row(c).Gap(6).AlignItems(ui.Center).Children(func() {
			ui.Text(c, assistantNameText()).FontSize(kit.FontCaption).TextColor(p.Ink2)
			ui.Text(c, clockText(event.CreatedAt)).Font("monospace").FontSize(kit.FontCaption).TextColor(p.Ink2)
			// How long its turn took, as a task's report says it.
			if event.Took > 0 {
				ui.Text(c, locales.ChatTook(m1Duration(event.Took, true))).FontSize(kit.FontCaption).TextColor(p.Ink3).SingleLine()
			}
			if note, shown := heyaNote(event); shown {
				ui.Text(c, note).FontSize(kit.FontCaption).TextColor(p.Ink2)
			}
		})
		if text != "" {
			a.textBlock(c, fmt.Sprintf("chat/%d", event.ID), ui.Column(c).FillWidth(), text, func() {
				a.markdownView(c, text, true)
			})
		}
		if event.Excerpt != "" {
			label := locales.ChatShowAll()
			if !folded {
				label = locales.ChatShowLess()
			}
			ui.Row(c).Children(func() {
				if kit.CompactOutlineButton(c, label).Clicked() {
					a.previewOpen[key] = folded
				}
			})
		}
		replyButtons(c, event.Text, offer)
		a.attachmentImages(c, event.Attachments)
	})
}

// heyaNote is the kind of an out event when it is not a plain reply.
func heyaNote(event heyaapi.Event) (string, bool) {
	if event.Type == "notice" {
		return locales.ChatNotice(), true
	}
	return "", false
}

// cardRow is a card in the chat: the card itself while it waits, answered
// right here, and one line with its outcome once settled.
func (a *App) cardRow(c *ui.Context, event heyaapi.Event, outcome string, snapshot appstate.Snapshot) {
	if pending := pendingForCard(snapshot, event); pending != nil {
		// A task's card is answered in the task; the chat only points there.
		if task := cardTask(*pending); task != 0 {
			a.taskJumpRow(c, waitingLine(event, task), clockText(event.CreatedAt), task)
			return
		}
		a.cardView(c, *pending, snapshot, true)
		return
	}
	// Settled, it asks nothing more: a quiet line, as a command's.
	if outcome == "" && event.Type == "question" {
		outcome = locales.ChatWaiting()
	}
	line := settledLine(event)
	if line == cardLine(event) {
		line = cardKind(event)
	}
	if outcome != "" {
		line += " · " + outcome
	}
	a.systemLine(c, line, clockText(event.CreatedAt))
}

// taskJumpRow is the line of a task's card that waits on the owner, which
// opens the task; it stands out from the lines about tasks, which ask nothing.
func (a *App) taskJumpRow(c *ui.Context, text, at string, task int64) {
	p := kit.Colors(c.Theme().Dark)
	row := ui.ButtonBase(c).FillWidth().Padding(3, 10).Radius(kit.RadiusControl).Border(1, p.AccentLine).Background(p.AccentSoft).Tooltip(locales.ChatOpenTask())
	row.Children(func() {
		ui.Row(c).Gap(8).AlignItems(ui.Center).Grow(1).Children(func() {
			ui.Text(c, text).FontSize(kit.FontBody).TextColor(p.Ink).SingleLine().Grow(1)
			ui.Text(c, at).Font("monospace").FontSize(kit.FontCaption).TextColor(p.Ink3)
			ui.Text(c, locales.ChatOpen()).FontSize(kit.FontCaption).TextColor(p.Ink2)
		})
	})
	if row.Clicked() {
		a.selectTask(task)
	}
}

// taskBlock is lines about tasks in a row, one block: each says what heya's
// reply said about its tasks and opens the first of them.
func (a *App) taskBlock(c *ui.Context, lines []chatRow) {
	p := kit.Colors(c.Theme().Dark)
	ui.Column(c).FillWidth().Radius(kit.RadiusBox).Border(1, p.Line).Background(p.Card).Children(func() {
		for i, line := range lines {
			row := ui.ButtonBase(c).FillWidth().Padding(6, 12).Tooltip(locales.ChatOpenTask())
			if i > 0 {
				row.BorderWidth(1, 0, 0, 0).BorderColor(p.Line)
			}
			row.Children(func() {
				ui.Row(c).Gap(10).AlignItems(ui.Start).Grow(1).Children(func() {
					ui.Text(c, taskNumbers(line.tasks)).Font("monospace").FontSize(kit.FontCaption).TextColor(p.Accent).Padding(1, 0, 0, 0)
					ui.Text(c, taskLineText(line)).FontSize(kit.FontBody).TextColor(p.Ink).Grow(1)
					ui.Text(c, clockText(line.event.CreatedAt)).Font("monospace").FontSize(kit.FontCaption).TextColor(p.Ink3).Padding(2, 0, 0, 0)
				})
			})
			if row.Clicked() {
				a.selectTask(line.tasks[0])
			}
		}
	})
}

// latestReplies are the tasks of a reply line that heya has not replied about
// since, so a task is one line in the chat, at its newest report, and the
// earlier replies are read in the task.
func latestReplies(event heyaapi.Event, lastReply map[int64]int64) []int64 {
	var tasks []int64
	for _, task := range event.Tasks {
		if lastReply[task] == event.ID {
			tasks = append(tasks, task)
		}
	}
	return tasks
}

// taskReplyRows are the chat's lines from heya's reply about tasks: what it
// says about each, with the tasks it says the same of on one line
// (「这批回报我核对完了：、、 都已完成。」).
func taskReplyRows(event heyaapi.Event, tasks []heyaapi.Task) []chatRow {
	var rows []chatRow
	for _, task := range event.Tasks {
		label := taskLine(event, task, tasks)
		if i := slices.IndexFunc(rows, func(row chatRow) bool { return row.label == label }); i >= 0 {
			rows[i].tasks = append(rows[i].tasks, task)
			continue
		}
		rows = append(rows, chatRow{kind: chatTaskReply, key: fmt.Sprintf("%d/%d", event.ID, task), event: event, tasks: []int64{task}, label: label})
	}
	return rows
}

// taskLine is what heya's reply says about a task, in the sentence heya sent
// (: 「有新回报」 said nothing), or,
// from a heya that sends none, which task has news.
func taskLine(event heyaapi.Event, task int64, tasks []heyaapi.Task) string {
	for _, line := range event.TaskLines {
		if line.Task == task && strings.TrimSpace(line.Line) != "" {
			return strings.TrimSpace(line.Line)
		}
	}
	for _, t := range tasks {
		if t.ID == task && t.Title != "" {
			return locales.ChatTaskReport(fmt.Sprint(task), t.Title)
		}
	}
	return locales.ChatReport(fmt.Sprint(task))
}

// taskNumbers are the tasks a line is about, as the block's first column.
func taskNumbers(tasks []int64) string {
	numbers := make([]string, len(tasks))
	for i, task := range tasks {
		numbers[i] = fmt.Sprintf("#%d", task)
	}
	return strings.Join(numbers, " ")
}

// taskLineText is a line's sentence beside its task numbers: without the
// number it starts with, when it is about that task alone.
func taskLineText(line chatRow) string {
	if len(line.tasks) == 1 {
		if rest, ok := strings.CutPrefix(line.label, fmt.Sprintf("#%d", line.tasks[0])); ok && (rest == "" || rest[0] < '0' || rest[0] > '9') {
			if rest = strings.TrimSpace(rest); rest != "" {
				return rest
			}
		}
	}
	return line.label
}

// withTask is a line that names its task, for where it stands alone.
func withTask(line string, task int64) string {
	number := fmt.Sprintf("#%d", task)
	if rest, ok := strings.CutPrefix(line, number); ok && (rest == "" || rest[0] < '0' || rest[0] > '9') {
		return line
	}
	return number + " " + line
}

// scheduleLine is the chat's line for a scheduled job's run: its name, not
// its prompt, which is the owner's config rather than their words.
func scheduleLine(event heyaapi.Event) string {
	if name := strings.TrimSpace(event.Schedule); name != "" {
		return locales.ChatScheduleName(name)
	}
	return locales.ChatScheduled()
}

// waitingLine is the chat's line for a task's card that waits on the owner:
// what it asks, with its task, rather than only 「heya 等你批准」.
func waitingLine(event heyaapi.Event, task int64) string {
	what := strings.TrimPrefix(cardLine(event), "Heya ")
	line := settledLine(event)
	if line == cardLine(event) {
		return fmt.Sprintf("#%d %s", task, what)
	}
	return withTask(line, task) + " · " + what
}

// cardKind names a settled card that says nothing of what it was about, as
// the iOS App does: 「 的审批」 rather than 「heya 等你批准 · 已批准」.
func cardKind(event heyaapi.Event) string {
	who := assistantNameText()
	if event.Approval != nil && event.Approval.Task != nil {
		who = fmt.Sprintf("#%d", *event.Approval.Task)
	}
	switch {
	case event.Type == "approval":
		return locales.ChatApproval(who)
	case event.Type == "question" && event.Question != nil && event.Question.Kind == "plan":
		return locales.ChatPlan(who)
	default:
		return locales.ChatQuestion(who)
	}
}

// unlistedChatCards are the main chat's cards whose event is not in the
// history read so far: they show over the box, so none goes unseen.
func (a *App) unlistedChatCards(snapshot appstate.Snapshot) []appstate.Card {
	shown := map[int64]bool{}
	for _, event := range snapshot.Events {
		if chatIsCard(event) {
			shown[event.ID] = true
		}
	}
	var cards []appstate.Card
	for _, card := range snapshot.Pending {
		if cardTask(card) == 0 && !shown[card.EventID] {
			cards = append(cards, card)
		}
	}
	return cards
}

// pendingForCard finds the left-column card this event made.
func pendingForCard(snapshot appstate.Snapshot, event heyaapi.Event) *appstate.Card {
	for i, card := range snapshot.Pending {
		if card.EventID == event.ID {
			return &snapshot.Pending[i]
		}
	}
	return nil
}

// ownerRow is the owner's message: a sand bubble on the right.
func (a *App) ownerRow(c *ui.Context, key string, tags []string, text, at, status string, p kit.Palette, images ...heyaapi.Attachment) {
	ui.Row(c).Gap(8).Justify(ui.End).Children(func() {
		ui.Column(c).Gap(3).MaxWidth(520).AlignItems(ui.End).Children(func() {
			ui.Row(c).Gap(6).AlignItems(ui.Center).Children(func() {
				for _, label := range tags {
					kit.Tag(c, label)
				}
				if at != "" {
					ui.Text(c, at).Font("monospace").FontSize(kit.FontCaption).TextColor(p.Ink2)
				}
				if status != "" {
					ui.Text(c, status).FontSize(kit.FontCaption).TextColor(p.Ink2)
				}
			})
			// Pictures above the words, as on the phone.
			a.ownerBubble(c, key, text, p, images)
		})
	})
}

// chatTags names where a message came from, when that was not this App.
func chatTags(event heyaapi.Event) []string {
	var tags []string
	switch event.Outlet {
	case "discord-dm":
		tags = append(tags, locales.ChatDiscordDM())
	case "discord-home":
		tags = append(tags, locales.ChatHomeChannel())
	}
	if event.Kind == "in" && event.Via == "schedule" {
		tags = append(tags, locales.ChatScheduled())
	}
	return tags
}

// decisionOutcomes maps each card to the last decision event about it, so a
// card answered on Discord reads as settled here too.
func decisionOutcomes(events []heyaapi.Event) map[string]string {
	outcomes := map[string]string{}
	for _, event := range events {
		decision := event.Decision()
		if decision == nil {
			continue
		}
		outcomes[decisionKey(*decision, false)] = stripLeadingSymbols(event.Text)
		if decision.Index != nil {
			// The whole-question lines also cover each open sub-question.
			outcomes[decisionKey(*decision, true)] = stripLeadingSymbols(event.Text)
		}
	}
	return outcomes
}

func decisionKey(decision heyaapi.Decision, whole bool) string {
	if decision.Target != "question" || decision.Index == nil || whole {
		return fmt.Sprintf("%s:%s", decision.Target, decision.TargetID)
	}
	return fmt.Sprintf("%s:%s:%d", decision.Target, decision.TargetID, *decision.Index)
}

// cardOutcome is the settled word after a card's line, "" while it waits.
func cardOutcome(event heyaapi.Event, outcomes map[string]string) string {
	if event.Kind != "out" {
		return ""
	}
	switch event.Type {
	case "approval":
		if event.Approval == nil {
			return ""
		}
		return outcomes[decisionKey(heyaapi.Decision{Target: "approval", TargetID: event.Approval.ID}, false)]
	case "question":
		if event.Question == nil {
			return ""
		}
		key := fmt.Sprintf("question:%s:%d", event.Question.ID, event.Question.Index)
		if text, ok := outcomes[key]; ok {
			return text
		}
		return outcomes[decisionKey(heyaapi.Decision{Target: "question", TargetID: event.Question.ID}, false)]
	}
	return ""
}

// dayLabel is 今天, 昨天, or a date.
func (a *App) dayLabel(ms int64, now time.Time) string {
	at := time.UnixMilli(ms)
	switch {
	case sameDay(at, now):
		return locales.ChatToday()
	case sameDay(at, now.AddDate(0, 0, -1)):
		return locales.ChatYesterday()
	case at.Year() == now.Year():
		return locales.ChatDayDate(fmt.Sprint(int(at.Month())), fmt.Sprint(at.Day()))
	default:
		return locales.ChatYearDate(fmt.Sprint(at.Year()), fmt.Sprint(int(at.Month())), fmt.Sprint(at.Day()))
	}
}

// chatSend is the box's send, also a reply's button's: too long, or not
// connected, and the words stay and it says why.
func (a *App) chatSend(text string, attachments []string) {
	if err := a.state.CheckMessage(text, attachments); err != nil {
		a.chatSendErr = err.Error()
		return
	}
	a.chatSendErr = ""
	a.sendChat(text, attachments...)
	a.sentFrom(&a.chatDraft, text, attachments)
}

func (a *App) sendChat(text string, attachments ...string) {
	text = strings.TrimSpace(text)
	if text == "" && len(attachments) == 0 {
		return
	}
	ctx := a.context()
	a.run(func() { _, _ = a.state.Send(ctx, text, attachments...) })
}

func (a *App) retryChat(clientID string) {
	ctx := a.context()
	a.run(func() { a.state.Retry(ctx, clientID) })
}

// loadHistory reads the newest page again, or the page before what is kept.
func (a *App) loadHistory(older bool) {
	ctx := a.context()
	a.run(func() {
		if older {
			a.state.LoadOlder(ctx)
			return
		}
		a.state.LoadLatest(ctx)
	})
}
