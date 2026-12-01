package main

import (
	"context"
	"fmt"
	"strings"
	"time"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"
)

// What an open child row says of the child's own record (老板 「如果想要看
// 子任务的详情可以怎么看」): its plan step by step, its latest report in its own
// words, and a way to its whole conversation, shown on the parent's page and
// read only. A child still has no page of its own.

// childRecord is a child's record as last read. sig is the row it was read
// for: the row saying something else (a step done, a new state) reads again.
type childRecord struct {
	sig     string
	detail  *heyaapi.TaskDetail
	loading bool
	failed  bool
	readAt  time.Time
	// sending is how many words were on their way to the child at the last
	// draw: one that left is read back at once, so it does not blink away.
	sending int
}

// childPage is what the App keeps for them: each read record, the reports
// opened whole, the child whose whole record is over its parent's page, and
// recordOnly while that record draws, so its entries offer nothing to do.
type childPage struct {
	records      map[int64]*childRecord
	reportOpen   map[int64]bool
	full         int64
	fullParent   int64
	fullChild    heyaapi.TaskChild
	fullOpen     bool
	activityOpen map[childDispatchKey]bool
	list         ui.ListState
	recordOnly   bool
}

// childReportFold is how much of a report an open row shows before 展开.
const childReportFold = 240

func childSig(child heyaapi.TaskChild) string {
	done, total := 0, 0
	if child.Plan != nil {
		done, total = child.Plan.Done, child.Plan.Total
	}
	return fmt.Sprintf("%d/%d|%s|%s|%s|%s", done, total, child.Step, child.Stuck, child.Reason, child.Column)
}

// loadChild reads a child's record once for what its row says now.
func (a *App) loadChild(child heyaapi.TaskChild) *childRecord {
	if a.child.records == nil {
		a.child.records, a.child.reportOpen = map[int64]*childRecord{}, map[int64]bool{}
	}
	rec := a.child.records[child.ID]
	if rec == nil {
		rec = &childRecord{}
		a.child.records[child.ID] = rec
	}
	sig := childSig(child)
	if rec.loading || rec.sig == sig {
		return rec
	}
	rec.loading, rec.sig = true, sig
	id := child.ID
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
		defer cancel()
		detail, err := a.state.PeekTask(ctx, id)
		a.uiUpdate(func() {
			rec.loading, rec.failed, rec.readAt = false, err != nil, time.Now()
			if err == nil {
				rec.detail = &detail
			}
		})
	}()
	return rec
}

// latestReport is the last thing the task itself reported; ok false when it
// has not reported yet.
func latestChildReport(timeline []heyaapi.TaskTimelineEntry) (heyaapi.TaskTimelineEntry, bool) {
	for i := len(timeline) - 1; i >= 0; i-- {
		if timeline[i].Kind == "report" && strings.TrimSpace(timeline[i].Text) != "" {
			return timeline[i], true
		}
	}
	return heyaapi.TaskTimelineEntry{}, false
}

// foldReport is a long report cut to its start; folded false when it fits.
func foldReport(text string) (start string, folded bool) {
	runes := []rune(strings.TrimSpace(text))
	if len(runes) <= childReportFold {
		return string(runes), false
	}
	return strings.TrimSpace(string(runes[:childReportFold])) + "…", true
}

// childOpenRow is an open child row: its steps, where it is, its latest
// report, and the way to its whole record.
func (a *App) childOpenRow(c *ui.Context, child heyaapi.TaskChild, p kit.Palette) {
	rec := a.loadChild(child)
	var steps []heyaapi.PlanStep
	if rec.detail != nil && rec.detail.Task.Plan != nil {
		steps = rec.detail.Task.Plan.Steps
	}
	ui.Column(c).FillWidth().Gap(4).Padding(0, 0, 6, 20).Children(func() {
		named := child
		named.Machine = a.childMachine(child)
		lines := childDetail(named)
		if len(steps) > 0 {
			planSteps(c, steps, p, false, childMoving(child))
			// The steps say how far; the count line would say it twice.
			if child.Plan != nil && child.Plan.Total > 0 {
				lines = lines[1:]
			}
		}
		for _, line := range lines {
			ui.Text(c, line).FontSize(kit.FontCaption).TextColor(p.Ink2)
		}
		a.childDispatchActivity(c, a.state.Snapshot(), child.ID, p)
		switch {
		case rec.detail != nil:
			if report, ok := latestChildReport(rec.detail.Timeline); ok {
				a.childReport(c, child.ID, report, p)
			}
		case rec.loading:
			ui.Text(c, locales.TaskChildLoading()).FontSize(kit.FontCaption).TextColor(p.Ink3)
		case rec.failed:
			fieldError(c, locales.TaskChildFailed()) // one child's row, not the page
		}
		ui.Row(c).Padding(2, 0, 0, 0).Children(func() {
			if kit.AccentTextButton(c, locales.TaskChildRecord()).Clicked() {
				a.openChildRecord(a.selectedTask(), child)
			}
		})
	})
}

// childReport is a child's latest report in its own words, a long one folded
// to its start until opened.
func (a *App) childReport(c *ui.Context, id int64, report heyaapi.TaskTimelineEntry, p kit.Palette) {
	text := handoffDisplayText(report.Text)
	start, folded := foldReport(text)
	open := a.child.reportOpen[id]
	ui.Column(c).Key(fmt.Sprintf("child-report-%d", id)).FillWidth().Gap(3).Padding(4, 0, 0, 0).Children(func() {
		ui.Row(c).Gap(6).AlignItems(ui.Center).Children(func() {
			ui.Text(c, locales.TaskChildLatest()).FontSize(kit.FontCaption).Bold().TextColor(p.Ink2).SingleLine()
			ui.Text(c, clockText(report.At)).Font("monospace").FontSize(kit.FontCaption).TextColor(p.Ink3)
		})
		if folded && !open {
			ui.Text(c, start).FontSize(kit.FontBody).TextColor(p.Ink).LineHeight(1.4).Pretty()
		} else {
			a.markdownView(c, text, true)
		}
		if folded {
			label := locales.TaskChildMore()
			if open {
				label = locales.TaskChildLess()
			}
			link := ui.ButtonBase(c).Label(label).Cursor(ui.CursorPointer)
			link.Children(func() { ui.Text(c, label).FontSize(kit.FontCaption).TextColor(p.Ink2).Underline().SingleLine() })
			if link.Clicked() {
				a.child.reportOpen[id] = !open
			}
		}
	})
}

// childFullShown is the child whose whole record is over this task's page; ok
// false when none is, or the one chosen belongs to another task.
func (a *App) openChildRecord(parent int64, child heyaapi.TaskChild) {
	a.child.full, a.child.fullOpen = child.ID, true
	a.child.fullParent, a.child.fullChild = parent, child
	a.child.list = ui.ListState{}
	a.child.activityOpen = nil
}

func (a *App) childFullShown(detail *heyaapi.TaskDetail) (heyaapi.TaskChild, bool) {
	if !a.child.fullOpen || a.child.full == 0 || detail == nil {
		return heyaapi.TaskChild{}, false
	}
	for _, child := range detail.Task.Children {
		if child.ID == a.child.full {
			return child, true
		}
	}
	if detail.Task.ID == a.child.fullParent && a.child.full == a.child.fullChild.ID {
		return a.child.fullChild, true
	}
	return heyaapi.TaskChild{}, false
}

// childRecordModal is a child's whole conversation in a layer over its
// parent's page (老板 「可以做成像手机一样展开吗？展开子任务详情，就跟父任务
// 会话一样」), drawn as the task page draws one, with nothing to send or
// answer: the box, the cards and the reply buttons are the parent's. Closing
// it (关闭, Escape, a click outside) leaves the parent's page where it was.
func (a *App) childRecordModal(c *ui.Context, snapshot appstate.Snapshot) {
	if !a.child.fullOpen {
		return
	}
	child, ok := a.childFullShown(snapshot.Task)
	if !ok || a.selectedTask() != snapshot.Task.Task.ID {
		a.child.fullOpen = false
		return
	}
	p := kit.Colors(c.Theme().Dark)
	rec := a.loadChild(child)
	_, h := c.Size()
	kit.ThemedDialog(c, &a.child.fullOpen, func(panel ui.Element) {
		panel.Label(locales.TaskChildRecordTitle(childLabel(child))).Padding(0).Gap(0).Background(p.Ground)
		ui.Column(c).Width(860).MaxWidthPercent(100).Height(max(320, h-120)).Children(func() {
			ui.Row(c).FillWidth().Gap(10).AlignItems(ui.Center).Padding(12, 20).BorderWidth(0, 0, 1, 0).BorderColor(p.Line).Children(func() {
				ui.Column(c).Grow(1).Shrink(1).Gap(2).Children(func() {
					ui.Text(c, locales.TaskChildRecordTitle(childLabel(child))).FontSize(kit.FontBody).Bold().TextColor(p.InkStrong).SingleLine()
					ui.Text(c, childState(child)+" · "+locales.TaskChildRecordOnly()).FontSize(kit.FontCaption).TextColor(p.Ink2).SingleLine()
				})
				if kit.CompactOutlineButton(c, locales.TaskChildRecordClose()).Clicked() {
					a.child.fullOpen = false
				}
			})
			ui.Column(c).FillWidth().Padding(8, 20).Children(func() {
				a.childDispatchActivity(c, snapshot, child.ID, p)
			})
			word := ""
			switch {
			case rec.detail == nil && rec.failed:
				word = locales.TaskChildFailed()
			case rec.detail == nil:
				word = locales.TaskChildLoading()
			}
			if word != "" {
				ui.Column(c).Grow(1).Padding(16, 28).Children(func() { ui.Text(c, word).FontSize(kit.FontBody).TextColor(p.Ink2) })
				return
			}
			a.childConversation(c, snapshot, child, rec)
		})
	})
}

// childRecordEvery is how often an open record is read again: the child's
// answer to what the owner says there shows up without closing the layer.
const childRecordEvery = 3 * time.Second

// childConversation is the layer's body: the child's conversation and, while
// the child is open, a box to speak to it: the
// words go to the child as the owner's own, its reports offer their replies
// as the task page's do, and heya tells the parent what was said.
func (a *App) childConversation(c *ui.Context, snapshot appstate.Snapshot, child heyaapi.TaskChild, rec *childRecord) {
	p := kit.Colors(c.Theme().Dark)
	detail := rec.detail
	id := child.ID
	onWay := len(a.state.TaskMessages(id))
	if !rec.loading && (time.Since(rec.readAt) >= childRecordEvery || onWay < rec.sending) {
		rec.sig = "" // read again
		a.loadChild(child)
	}
	rec.sending = onWay
	c.After(childRecordEvery)
	queue := snapshot.Queue.Task(id)
	active := taskActive(detail.Task.Status)
	timeline := detail.Timeline
	took, _ := turnTimes(timeline)
	// The replies a report offers, as on a task's page: what came since anyone
	// last spoke, while the child waits.
	offerFrom := 0
	for i, entry := range timeline {
		if entry.Kind == "owner" || entry.Kind == "heya" {
			offerFrom = i + 1
		}
	}
	var offer *replyOffer
	if active && detail.Task.Status != "running" {
		offer = &replyOffer{send: func(text string) { a.sendTaskMessage(id, text, nil, nil, "action") }, busy: a.state.TaskSending(id)}
	}
	var sending []appstate.TaskMessage
	for _, message := range a.state.TaskMessages(id) {
		if !shownOnPage(message, detail, queue) {
			sending = append(sending, message)
		}
	}
	rows := len(timeline) + len(sending)
	if rows == 0 {
		ui.Column(c).Grow(1).Padding(16, 28).Children(func() {
			ui.Text(c, locales.TaskChildRecordEmpty()).FontSize(kit.FontBody).TextColor(p.Ink2)
		})
	} else {
		a.child.list.Key = func(i int) any {
			if i >= len(timeline) {
				return "sending:" + sending[i-len(timeline)].ClientID
			}
			return fmt.Sprintf("%d:%s:%d", timeline[i].At, timeline[i].Kind, i)
		}
		a.child.list.FollowEnd = true
		ui.List(c, &a.child.list, rows, func(i int) {
			ui.Column(c).FillWidth().Padding(6, 28).Gap(12).Children(func() {
				if i >= len(timeline) {
					a.taskMessageRow(c, id, sending[i-len(timeline)])
					return
				}
				entry := timeline[i]
				var entryOffer *replyOffer
				if i >= offerFrom {
					entryOffer = offer
				}
				a.child.recordOnly = true
				a.timelineEntry(c, id, fmt.Sprintf("child/%d/%d:%s:%d", id, entry.At, entry.Kind, i), entry, took[i], entryOffer, nil)
				a.child.recordOnly = false
			})
		}).Grow(1).Padding(10, 0, 8, 0)
	}
	if active {
		ui.Column(c).FillWidth().Padding(4, 20, 14, 20).Children(func() { a.taskComposer(c, detail, queue, snapshot) })
	}
}
