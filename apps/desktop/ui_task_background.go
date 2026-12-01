package main

import (
	"heya/apps/desktop/locales"
	"strings"
	"time"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
)

// taskBackgroundView is what a task left running, at the foot of its page:
// 「● 后台在跑 3 个 ⌄」 and a line each, the kind quiet before what it is for
// and how long right after it; a narrow pane cuts what it is for. A
// click anywhere on it folds the lines away, leaving the count, and another
// opens them again, as the plan card does.
func (a *App) taskBackgroundView(c *ui.Context, id int64, title string, lines []backgroundLine) {
	p := kit.Colors(c.Theme().Dark)
	folded := a.backgroundFolded[id]
	label := locales.TaskBackgroundFold()
	if folded {
		label = locales.TaskBackgroundShow()
	}
	block := ui.ButtonBase(c).Label(label).FillWidth().Children(func() {
		ui.Column(c).Gap(3).FillWidth().Children(func() {
			ui.Row(c).Gap(6).AlignItems(ui.Center).Children(func() {
				ui.Text(c, title).FontSize(kit.FontBody).TextColor(p.Ink2).LineHeight(1.35).Pretty()
				ui.Text(c, kit.FoldChevron(!folded)).FontSize(kit.FontBody).TextColor(p.Ink3)
			})
			if folded {
				return
			}
			for i, line := range lines {
				ui.Row(c).Key(i).Gap(8).AlignItems(ui.Center).FillWidth().Padding(0, 0, 0, 14).Children(func() {
					ui.Text(c, line.kind).FontSize(kit.FontCaption).TextColor(p.Ink3).Width(40).Shrink(0).SingleLine()
					ui.Text(c, line.label).FontSize(kit.FontBody).TextColor(p.Ink2).SingleLine()
					ui.Text(c, line.elapsed).FontSize(kit.FontCaption).TextColor(p.Ink3).Shrink(0).SingleLine()
				})
			}
		})
	})
	if block.Clicked() {
		a.backgroundFolded[id] = !folded
	}
}

// backgroundShown is how many lines what a task left running takes at most:
// past it, the oldest one fewer and how many more.
const backgroundShown = 6

// backgroundLine is one thing a task left running: which kind, what for, how long.
type backgroundLine struct{ kind, label, elapsed string }

// taskBackgroundLines is what the task left running after its turn, one line
// each with what it is for and how long it has run, so an idle task that still
// builds or still has agents researching does not look done (「我看
// 不出在不在跑」, 2026-11-02「在干活的时候我需要知道在干什么活」); none, no lines.
func taskBackgroundLines(task heyaapi.Task, now time.Time) (title string, lines []backgroundLine) {
	all := len(task.Background)
	if all == 0 {
		return "", nil
	}
	shown := task.Background
	if all > backgroundShown {
		shown = shown[:backgroundShown-1]
	}
	for _, b := range shown {
		lines = append(lines, backgroundLine{backgroundKind(b), b.Label, elapsedText(now.UnixMilli() - b.StartedAt)})
	}
	if more := all - len(shown); more > 0 {
		lines = append(lines, backgroundLine{label: locales.TaskBackgroundMore(more)})
	}
	return locales.TaskBackgroundRunning(all), lines
}

// backgroundNext is how long until one of what the task left running reads a
// different time; none, 0.
func backgroundNext(task heyaapi.Task, now time.Time) time.Duration {
	var next time.Duration
	for _, b := range task.Background {
		if wait := elapsedNext(now.UnixMilli() - b.StartedAt); next == 0 || wait < next {
			next = wait
		}
	}
	return next
}

// backgroundKind says what runs: an agent, a server left up, or a shell
// command (all a server before  lists, without a kind).
func backgroundKind(b heyaapi.TaskBackground) string {
	if b.Kind == "agent" {
		return locales.TaskBackgroundAgent()
	}
	if b.Service {
		return locales.TaskBackgroundService()
	}
	return locales.TaskBackgroundCommand()
}

// taskBackgroundSummary counts what runs by kind, for the row of a task that
// reads Running only for it.
func taskBackgroundSummary(task heyaapi.Task, clocks ...time.Time) string {
	var latest *int64
	for _, b := range task.Background {
		if b.Kind == "command" && !b.Service && b.ActiveAt != nil && (latest == nil || *b.ActiveAt > *latest) {
			latest = b.ActiveAt
		}
	}
	agents, services := 0, 0
	for _, b := range task.Background {
		if b.Kind == "agent" {
			agents++
		} else if b.Service {
			services++
		}
	}
	var parts []string
	if agents > 0 {
		parts = append(parts, locales.TaskBackgroundAgents(agents))
	}
	if commands := len(task.Background) - agents - services; commands > 0 {
		parts = append(parts, locales.TaskBackgroundCommands(commands))
	}
	if services > 0 {
		parts = append(parts, locales.TaskBackgroundServices(services))
	}
	summary := locales.TaskBackgroundSummary(strings.Join(parts, locales.CommonListSeparator()))
	if latest == nil || len(clocks) == 0 {
		return summary
	}
	minutes := (clocks[0].UnixMilli() - *latest) / 60_000
	if minutes < 2 {
		return locales.TaskBackgroundRecent(summary)
	}
	if minutes >= 60 {
		return locales.TaskBackgroundQuietHours(summary, int(minutes/60))
	}
	return locales.TaskBackgroundQuietMinutes(summary, int(minutes))
}
