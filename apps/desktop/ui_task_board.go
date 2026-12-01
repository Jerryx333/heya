package main

import (
	"strconv"
	"strings"
	"time"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"
)

// 老板,: a task's subtasks are a board at the right of its
// page, not a list over the box. Four fixed lanes in that order (轮到你 / 在做 /
// 在等别的 / 做完了), a bar and legend of all of them at the top, 做完了 folded to
// one line until opened, and each card saying what it does now, how far its
// plan got, on which computer, and how long it has been quiet. The owner opens
// the board from the header button or the fold line over the box; it starts
// shut whatever the window's width. The
// click opens the board for the one task on screen only; switching tasks or
// restarting Heya shuts it again. A child's approval or question card is
// never drawn on the board: it stays in the conversation under a line naming
// the child, once, so the buttons are in the main window. A child
// still has no page of its own, and a card never says which seat
// works on it: the owner does not see seats.

// boardQuietAfter and boardStuckAfter are when a card says it has not moved:
// gray from 15 minutes, the accent from 30.
const (
	boardQuietAfter = 15 * time.Minute
	boardStuckAfter = 30 * time.Minute
)

// boardCounts is how many children are in each lane; done counts closed ones too.
type boardCounts struct {
	you, running, waiting, done int
}

func boardCountsOf(children []heyaapi.TaskChild) boardCounts {
	var c boardCounts
	for _, child := range children {
		switch boardLane(child) {
		case "you":
			c.you++
		case "running":
			c.running++
		case "waiting":
			c.waiting++
		default:
			c.done++
		}
	}
	return c
}

// boardLane groups a child in one of the four fixed lanes: a closed child is
// finished, so it is in 做完了.
func boardLane(child heyaapi.TaskChild) string {
	switch child.Column {
	case "you", "running", "waiting":
		return child.Column
	}
	return "done"
}

func boardGroupName(lane string) string {
	switch lane {
	case "you":
		return locales.TaskBoardGroupYou()
	case "running":
		return locales.TaskBoardGroupRunning()
	case "waiting":
		return locales.TaskBoardGroupWaiting()
	}
	return locales.TaskBoardGroupDone()
}

// boardState is a card's word at its top right: why it is in 轮到你 when that
// says something (a card, an error, stuck, a question), else its lane. A child
// that asks its parent first  waits in 在等别的, but its card still
// says 在问主任务; other children there say the group's name.
func boardState(child heyaapi.TaskChild) string {
	switch boardLane(child) {
	case "you":
		switch child.Reason {
		case "card":
			return locales.TaskBoardCardState()
		case "error":
			return locales.TaskChildError()
		case "undelivered":
			return locales.TaskChildUndelivered()
		case "stuck", "quiet-stuck", "long-command":
			return locales.TaskChildStuck()
		case "halfway":
			return locales.TaskBoardHalfwayState()
		case "decide", "do", "reopened":
			return childState(child)
		}
		// A card in 轮到你 with nothing more to say still says what it waits for
		//: the group's name is on the heading, not on the card.
		return locales.TaskBoardCardState()
	case "waiting":
		if child.Reason == "decide" || child.Reason == "do" {
			return locales.TaskChildAsks()
		}
	}
	return boardGroupName(boardLane(child))
}

// taskBoardShown says whether the task on screen has its board open: only the
// one whose header button or fold line the owner just clicked, in memory for
// this run. Entering any task starts shut, and switching tasks or restarting
// Heya shuts it again.
func (a *App) taskBoardShown(id int64, children []heyaapi.TaskChild) bool {
	return len(children) > 0 && a.boardOpenTask == id
}

// setTaskBoard opens or shuts the board of the task on screen, in memory only.
// Nothing is written to task-page.json, so reopening Heya starts shut (// 「默认不要再右边展示」).
func (a *App) setTaskBoard(id int64, open bool) {
	if open {
		a.boardOpenTask = id
	} else if a.boardOpenTask == id {
		a.boardOpenTask = 0
	}
}

// revealChildBoard opens 做完了 for the child the owner asked for from
// elsewhere, once the page has its children: a finished child
// would otherwise stay folded away. It also drops a previous task's open board
// when the page switches to another task, so that task starts shut again (// 「默认不要再右边展示」).
func (a *App) revealChildBoard(id int64, children []heyaapi.TaskChild) {
	if a.boardOpenTask != 0 && a.boardOpenTask != id {
		a.boardOpenTask = 0
	}
	child := a.boardFocusChild[id]
	if child == 0 {
		return
	}
	for _, c := range children {
		if c.ID != child {
			continue
		}
		if boardLane(c) == "done" {
			if a.taskBoardDone == nil {
				a.taskBoardDone = map[int64]bool{}
			}
			a.taskBoardDone[id] = true
		}
		delete(a.boardFocusChild, id)
		return
	}
}

// taskPageAndBoard draws a task's page and, while the owner has opened the
// board, the board at its right. The rest of the page keeps the width
// left. Nothing on the page opens the board by itself (,
//): a new card stays in the conversation.
func (a *App) taskPageAndBoard(c *ui.Context, snapshot appstate.Snapshot) {
	id := a.selectedTask()
	var children []heyaapi.TaskChild
	if detail := snapshot.Task; detail != nil && detail.Task.ID == id {
		children = detail.Task.Children
	}
	a.revealChildBoard(id, children)
	if !a.taskBoardShown(id, children) {
		a.taskDetail(c, snapshot)
		return
	}
	ui.Row(c).FillWidth().Grow(1).FillHeight().Children(func() {
		ui.Column(c).Grow(1).FillHeight().Children(func() { a.taskDetail(c, snapshot) })
		a.taskBoard(c, id, children)
	})
}

// boardHeaderButton is the way back to a shut board, next to 关闭:
// how many children, and how many of them wait on the owner.
func (a *App) boardHeaderButton(c *ui.Context, id int64, task heyaapi.Task, board bool) {
	if board || len(task.Children) == 0 {
		return
	}
	asks := boardCountsOf(task.Children).you
	label := locales.TaskBoardOpenButton(asks, len(task.Children))
	if asks == 0 {
		// Nothing waits on the owner: the count alone, as the
		// fold line over the box says it.
		label = locales.TaskBoardFoldLine(len(task.Children))
	}
	if kit.OutlineButton(c, label).Tooltip(locales.TaskBoardOpen()).Clicked() {
		a.setTaskBoard(id, true)
	}
}

// boardRowCounts ends a listed parent's row with its children's bar and
// 做完/总数; a task without children has neither.
func (a *App) boardRowCounts(c *ui.Context, task heyaapi.Task, p kit.Palette) {
	counts := task.ChildCounts
	if counts == nil || counts.Total <= 0 {
		return
	}
	ui.Row(c).FillWidth().Gap(8).AlignItems(ui.Center).Children(func() {
		boardSegmentBar(c, boardCounts{you: counts.You, running: counts.Running, waiting: counts.Waiting, done: counts.Done}, p, 3).Grow(1)
		ui.Text(c, locales.TaskBoardRowCount(counts.Done, counts.Total)).FontSize(kit.FontCaption).TextColor(p.Ink3).SingleLine()
	})
}

// boardFoldLineIfShut is the one line over the box while the board is shut
//: the way back, with how many subtask cards wait in the conversation.
func (a *App) boardFoldLineIfShut(c *ui.Context, id int64, children []heyaapi.TaskChild, waiting int, p kit.Palette) {
	if len(children) == 0 || a.taskBoardShown(id, children) {
		return
	}
	a.boardFoldLine(c, id, children, waiting, p)
}

// taskBoard is the panel at the right of a task's page: its title and
// collapse, the total bar and legend, then the four lanes with their cards.
func (a *App) taskBoard(c *ui.Context, id int64, children []heyaapi.TaskChild) {
	p := kit.Colors(c.Theme().Dark)
	counts := boardCountsOf(children)
	// A card in 在做 ages while it is read: draw again each minute, as the
	// list's running row does.
	if counts.running > 0 {
		c.After(time.Minute)
	}
	// A child's approval or question card is never drawn here: it stays in the
	// conversation, once.
	w, _ := c.Size()
	a.boardResizer(c, w)
	ui.Column(c).Width(a.boardDrawWidth(w)).FillHeight().Background(p.Ground).BorderWidth(1, 0, 0, 0).BorderColor(p.Line).Children(func() {
		ui.Row(c).FillWidth().Gap(8).AlignItems(ui.Center).Padding(14, 14, 8, 14).Children(func() {
			ui.Text(c, locales.TaskBoardTitle(len(children))).FontSize(kit.FontBody).Bold().TextColor(p.InkStrong).Grow(1).SingleLine()
			collapse := ui.ButtonBase(c).Label(locales.TaskBoardCollapse()).Tooltip(locales.TaskBoardCollapse()).
				Size(28, 28).Radius(kit.RadiusControl)
			if collapse.Hovered() {
				collapse.Background(p.Hover)
			}
			collapse.Children(func() {
				ui.Text(c, "›").FontSize(kit.FontEmphasis).TextColor(p.Ink3).Margin(ui.Auto)
			})
			if collapse.Clicked() {
				a.setTaskBoard(id, false)
			}
		})
		ui.Column(c).FillWidth().Padding(0, 14, 10, 14).Gap(8).
			BorderWidth(0, 0, 1, 0).BorderColor(p.Line).Children(func() {
			boardSegmentBar(c, counts, p, 6).FillWidth()
			boardLegend(c, counts, p)
		})
		ui.Scroll(c).Grow(1).Padding(12, 10, 16, 10).Children(func() {
			ui.Column(c).FillWidth().Gap(16).Children(func() {
				a.boardLane(c, id, "you", children, p)
				a.boardLane(c, id, "running", children, p)
				a.boardLane(c, id, "waiting", children, p)
				a.boardDoneLane(c, id, children, p)
			})
		})
	})
}

// boardSegmentBar is the total bar: done, running, you, waiting, each as wide
// as its share; an empty lane leaves no segment. The waiting lane is an
// outline, the running lane lighter ink.
func boardSegmentBar(c *ui.Context, counts boardCounts, p kit.Palette, height float32) ui.Element {
	segment := func(n int, color ui.Color, outline bool) {
		if n <= 0 {
			return
		}
		box := ui.Box(c).Grow(float32(n)).Height(height).Radius(height / 2)
		if outline {
			box.Border(1, p.ButtonLine)
		} else {
			box.Background(color)
		}
	}
	return ui.Row(c).Height(height).Gap(2).Children(func() {
		segment(counts.done, p.Ink3, false)
		segment(counts.running, p.Ink3.Alpha(0.45), false)
		segment(counts.you, p.Accent, false)
		segment(counts.waiting, ui.Color{}, true)
	})
}

// boardLegend names the lanes the bar has, with their counts; an empty lane
// is left out, as its segment is.
func boardLegend(c *ui.Context, counts boardCounts, p kit.Palette) {
	item := func(n int, name string, color ui.Color, outline bool) {
		if n <= 0 {
			return
		}
		ui.Row(c).Gap(4).AlignItems(ui.Center).Children(func() {
			box := ui.Box(c).Size(8, 8).Radius(2)
			if outline {
				box.Border(1, p.Ink3)
			} else {
				box.Background(color)
			}
			ui.Text(c, locales.TaskBoardLegend(n, name)).FontSize(kit.FontCaption).TextColor(p.Ink3).SingleLine()
		})
	}
	ui.Row(c).FillWidth().Gap(10).Wrap().Children(func() {
		item(counts.done, locales.TaskBoardLegendDone(), p.Ink3, false)
		item(counts.running, boardGroupName("running"), p.Ink3.Alpha(0.45), false)
		item(counts.you, boardGroupName("you"), p.Accent, false)
		item(counts.waiting, boardGroupName("waiting"), ui.Color{}, true)
	})
}

// boardLane is one of the first three lanes: its heading with the count, then
// a card per child. An empty lane draws nothing; a child's approval or
// question card is in the conversation, not here.
func (a *App) boardLane(c *ui.Context, id int64, lane string, children []heyaapi.TaskChild, p kit.Palette) {
	var in []heyaapi.TaskChild
	for _, child := range children {
		if boardLane(child) == lane {
			in = append(in, child)
		}
	}
	if len(in) == 0 {
		return
	}
	ink := p.Ink3
	if lane == "you" {
		ink = p.Accent
	}
	ui.Column(c).FillWidth().Gap(8).Children(func() {
		ui.Text(c, locales.TaskBoardGroupCount(len(in), boardGroupName(lane))).FontSize(kit.FontCaption).Bold().TextColor(ink).SingleLine()
		for _, child := range in {
			a.boardCard(c, child, p)
		}
	})
}

// boardDoneLane is 做完了, folded to one line until the owner opens it: the
// lane is the quietest, and its cards are only read sometimes.
func (a *App) boardDoneLane(c *ui.Context, id int64, children []heyaapi.TaskChild, p kit.Palette) {
	var in []heyaapi.TaskChild
	for _, child := range children {
		if boardLane(child) == "done" {
			in = append(in, child)
		}
	}
	if len(in) == 0 {
		return
	}
	open := a.taskBoardDone[id]
	chevron := "›"
	if open {
		chevron = "⌄"
	}
	heading := ui.ButtonBase(c).Label(locales.TaskBoardGroupCount(len(in), boardGroupName("done"))).FillWidth()
	heading.Children(func() {
		ui.Row(c).FillWidth().Gap(6).AlignItems(ui.Center).Children(func() {
			ui.Text(c, locales.TaskBoardGroupCount(len(in), boardGroupName("done"))).FontSize(kit.FontCaption).Bold().TextColor(p.Ink3).SingleLine()
			ui.Spacer(c)
			ui.Text(c, chevron).FontSize(kit.FontCaption).TextColor(p.Ink3)
		})
	})
	if heading.Clicked() {
		if a.taskBoardDone == nil {
			a.taskBoardDone = map[int64]bool{}
		}
		a.taskBoardDone[id] = !open
		return
	}
	if !open {
		return
	}
	ui.Column(c).FillWidth().Gap(8).Children(func() {
		for _, child := range in {
			a.boardCard(c, child, p)
		}
	})
}

// boardCard is one child on the board: its title and word, what it does now,
// how far its plan got, the computer and how long it has been quiet; a click
// opens in place what the row used to show (steps, latest report, the whole
// record). Never its seat.
func (a *App) boardCard(c *ui.Context, child heyaapi.TaskChild, p kit.Palette) {
	box := ui.Column(c).FillWidth().Gap(6).Padding(10).Radius(kit.RadiusBox).Background(p.Card)
	if boardLane(child) == "you" {
		box.Border(1, p.AccentLine)
	} else {
		box.Border(1, p.Line)
	}
	open := a.childOpen[child.ID]
	box.Children(func() {
		head := ui.ButtonBase(c).Label(childLabel(child)).FillWidth()
		head.Children(func() {
			ui.Column(c).FillWidth().Gap(4).Children(func() {
				ui.Row(c).FillWidth().Gap(8).AlignItems(ui.Center).Children(func() {
					ui.Text(c, "#"+strconv.FormatInt(int64(child.ID), 10)).FontSize(kit.FontBody).TextColor(p.Ink3).SingleLine()
					ui.Text(c, child.Title).FontSize(kit.FontBody).Bold().TextColor(p.Ink).SingleLine().Grow(1)
					ink, bold := p.Ink3, false
					if boardLane(child) == "you" {
						ink, bold = p.Accent, true
					}
					state := ui.Text(c, boardState(child)).FontSize(kit.FontCaption).TextColor(ink).SingleLine()
					if bold {
						state.Bold()
					}
				})
				if child.Why != "" {
					ui.Text(c, child.Why).FontSize(kit.FontCaption).TextColor(p.Ink2)
				} else if child.Step != "" {
					ui.Text(c, locales.TaskBoardDoing(child.Step)).FontSize(kit.FontCaption).TextColor(p.Ink2).SingleLine()
				}
				a.childDispatchCardActivity(c, a.state.Snapshot(), child, p)
				ui.Row(c).FillWidth().Gap(6).AlignItems(ui.Center).Children(func() {
					if child.Plan != nil && child.Plan.Total > 0 {
						boardPlanBar(c, child.Plan.Done, child.Plan.Total, p, boardLane(child) == "you")
						ui.Text(c, childProgress(child)).FontSize(kit.FontCaption).TextColor(p.Ink3).SingleLine()
					}
					if child.Machine != "" {
						ui.Text(c, a.childMachine(child)).FontSize(kit.FontCaption).TextColor(p.Ink3).SingleLine()
					}
					if text := boardBackground(child, a.now()); text != "" {
						ui.Spacer(c)
						ui.Text(c, text).FontSize(kit.FontCaption).TextColor(p.Ink3).SingleLine()
					} else if text, stuck := boardQuiet(child, a.now()); text != "" {
						ui.Spacer(c)
						quiet := ui.Text(c, text).FontSize(kit.FontCaption).TextColor(p.Ink3).SingleLine()
						if stuck {
							quiet.TextColor(p.Accent).Bold()
						}
					}
				})
			})
		})
		if head.Clicked() {
			a.childOpen[child.ID] = !open
		}
		if open {
			a.childOpenRow(c, child, p)
		}
	})
}

// boardPlanBar is a card's quiet progress: 56 wide, 4 high, the done part in
// the ink (the accent for a child waiting on the owner), the rest empty.
func boardPlanBar(c *ui.Context, done, total int, p kit.Palette, accent bool) {
	ink := p.Ink3
	if accent {
		ink = p.Accent
	}
	bar := ui.Row(c).Width(56).Height(4).Radius(2).Background(p.Card2).Border(1, p.Line)
	bar.Children(func() {
		if done > 0 {
			ui.Box(c).Grow(float32(done)).Height(4).Background(ink)
		}
		if total-done > 0 {
			ui.Box(c).Grow(float32(total - done)).Height(4)
		}
	})
}

// boardFoldLine is what the box has over it while the board is shut: one
// line naming the children, the lanes that have any, and how many cards wait
// on the owner. A click opens the board.
func (a *App) boardFoldLine(c *ui.Context, id int64, children []heyaapi.TaskChild, waiting int, p kit.Palette) {
	counts := boardCountsOf(children)
	var parts []string
	for _, lane := range []struct {
		name string
		n    int
	}{{"you", counts.you}, {"running", counts.running}, {"waiting", counts.waiting}, {"done", counts.done}} {
		if lane.n > 0 {
			parts = append(parts, locales.TaskBoardLegend(lane.n, boardGroupName(lane.name)))
		}
	}
	line := ui.ButtonBase(c).Label(locales.TaskBoardOpen()).Tooltip(locales.TaskBoardOpen()).FillWidth()
	line.Children(func() {
		ui.Row(c).FillWidth().Gap(8).AlignItems(ui.Center).Padding(6, 10).Radius(kit.RadiusControl).Background(p.Card2).Children(func() {
			ui.Text(c, "›").FontSize(kit.FontCaption).TextColor(p.Ink3)
			ui.Text(c, locales.TaskBoardFoldLine(len(children))).FontSize(kit.FontCaption).Bold().TextColor(p.Ink2).SingleLine()
			if len(parts) > 0 {
				ui.Text(c, strings.Join(parts, " · ")).FontSize(kit.FontCaption).TextColor(p.Ink3).SingleLine()
			}
			if waiting > 0 {
				ui.Spacer(c)
				ui.Text(c, locales.TaskBoardWaitingCards(waiting)).FontSize(kit.FontCaption).Bold().TextColor(p.Accent).SingleLine()
			}
		})
	})
	if line.Clicked() {
		a.setTaskBoard(id, true)
	}
}

// boardBackground is a 在做 card's line while it left something running
//: what runs and how long, instead of a quiet age.
// Only 在做; a task in 在等别的 waits on something else.
func boardBackground(child heyaapi.TaskChild, now time.Time) string {
	if boardLane(child) != "running" || len(child.Background) == 0 {
		return ""
	}
	b := child.Background[0]
	return locales.TaskBoardBackground(b.Label, spanText(now.UnixMilli()-b.StartedAt))
}

// boardQuiet is a 在做 card's age in words (: only 在做, not
// 在等别的): none before 15 minutes, gray 没动静 from there, the accent 卡住
// from 30, and whole hours once it is an hour or more. A child from an older
// heya has no time and says nothing. Nothing running:
// background work says what runs instead, and a turn under way is not quiet.
func boardQuiet(child heyaapi.TaskChild, now time.Time) (text string, stuck bool) {
	if boardLane(child) != "running" || len(child.Background) > 0 || child.Reason == "running" {
		return "", false
	}
	if child.LastActionAt <= 0 {
		return "", false
	}
	quiet := now.Sub(time.UnixMilli(child.LastActionAt))
	if quiet < boardQuietAfter {
		return "", false
	}
	minutes := int(quiet / time.Minute)
	hours := minutes / 60
	if quiet >= boardStuckAfter {
		if hours > 0 {
			return locales.TaskBoardStuckHours(hours), true
		}
		return locales.TaskBoardStuck(minutes), true
	}
	if hours > 0 {
		return locales.TaskBoardQuietHours(hours), false
	}
	return locales.TaskBoardQuiet(minutes), false
}
