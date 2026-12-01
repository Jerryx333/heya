package main

import (
	"fmt"
	"math"
	"strings"
	"time"

	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"
)

// 别的电脑: the owner's other computers a whole task can move to, in
// Settings → 设备, each with a line of how it is (GET /api/computers).
type computersView struct {
	list    []heyaapi.Computer
	self    string    // the name of the computer heya runs on, "" before it says
	askedAt time.Time // when the last read started; zero before the first
	loading bool
}

// computersEvery is how often the list is read again while the tab is drawn.
const computersEvery = 15 * time.Second

// refreshComputers reads the list once. A read that fails keeps what was
// shown, including when the required route returns 404.
func (a *App) refreshComputers() {
	v := &a.computers
	if v.loading {
		return
	}
	v.loading, v.askedAt = true, a.now()
	ctx := a.context()
	a.run(func() {
		list, err := a.state.Computers(ctx)
		a.uiUpdate(func() {
			v.loading = false
			if err == nil {
				v.list = list.Computers
				if list.Self != nil {
					v.self = list.Self.Name
				}
			}
		})
		a.stateChanged()
	})
}

// otherComputers is the section. It reads the list when drawn and again
// every computersEvery while the tab stays drawn, so nothing is read with
// Settings closed or on another tab. Nothing to list, no section.
func (a *App) otherComputers(c *ui.Context) {
	v := &a.computers
	wait := computersEvery - a.now().Sub(v.askedAt)
	if v.askedAt.IsZero() || wait <= 0 {
		a.refreshComputers()
		wait = computersEvery
	}
	c.After(max(wait, time.Second))
	if len(v.list) == 0 {
		return
	}
	p := kit.Colors(c.Theme().Dark)
	seatSection(c, locales.ComputersTitle(), locales.ComputersNote(), func() {
		for i, computer := range v.list {
			if i > 0 {
				kit.NavRule(c)
			}
			line, warn := computerLine(computer)
			ink := p.Ink2
			if warn {
				ink = p.Amber
			}
			ui.Row(c).Padding(10, 14).Gap(12).AlignItems(ui.Baseline).FillWidth().Children(func() {
				ui.Text(c, computer.Name).FontSize(kit.FontBody).TextColor(p.Ink).SingleLine().MaxWidth(200)
				ui.Text(c, line).FontSize(kit.FontBody).TextColor(ink).Grow(1).Selectable()
			})
		}
	})
}

// computerLine is a computer's line, 「空闲 92% · 1/2 在跑 · Claude ✓ Codex ✓」,
// and whether it is a problem to show in the warning color.
func computerLine(computer heyaapi.Computer) (string, bool) {
	switch {
	case computer.Mode == "off":
		return locales.ComputersOff(), false
	case computer.Mode == "ssh":
		return locales.ComputersSSH(), false
	case computer.Compatibility == "peer-too-old":
		return locales.ComputersPeerTooOld(), true
	case computer.Compatibility == "local-too-old":
		return locales.ComputersLocalTooOld(), true
	case computer.Error == "unreachable":
		return locales.ComputersUnreachable(), true
	case computer.Error == "no-support":
		return locales.ComputersNoSupport(), true
	case computer.Error == "key-changed":
		return locales.ComputersKeyChanged(), true
	case computer.Error != "" || computer.Reading == nil:
		return locales.ComputersNoReading(), computer.Error != ""
	}
	s := computer.Reading.Status
	parts := []string{
		locales.ComputersIdle(int(math.Round(s.CPUIdle * 100))),
	}
	// 1000 and up is heya's NO_CAP: no fixed number.
	if s.Capacity != nil && *s.Capacity < 1000 {
		parts = append(parts, locales.ComputersRunning(s.Running, *s.Capacity))
	} else {
		parts = append(parts, locales.ComputersRunningAny(s.Running))
	}
	var agents []string
	for _, agent := range s.Agents {
		mark := "?"
		switch agent.State() {
		case "ready":
			mark = "✓"
		case "not-ready":
			mark = "✗"
		}
		agents = append(agents, fmt.Sprintf("%s %s", agentName(agent.Kind), mark))
	}
	if len(agents) > 0 {
		parts = append(parts, strings.Join(agents, " "))
	}
	return strings.Join(parts, " · "), false
}

// computerTag is the small mark on a task that runs on another computer:
// Keep its location even when disconnected; only the small icon warns.
// Nothing for a task running here.
func computerTag(c *ui.Context, computer *heyaapi.TaskComputer, size float32) {
	if computer == nil || computer.Name == "" {
		return
	}
	p := kit.Colors(c.Theme().Dark)
	ui.Row(c).Gap(4).AlignItems(ui.Center).Children(func() {
		ui.Text(c, locales.TasksOnComputer(computer.Name)).FontSize(size).LineHeight(1).TextColor(p.Ink2).SingleLine().MaxWidth(180)
		if computer.Quiet {
			ink := p.Ink3
			now := time.Now()
			if quietComputerLong(computer, now) {
				ink = p.Amber
			} else if computer.QuietSince > 0 {
				c.After(time.UnixMilli(computer.QuietSince).Add(5 * time.Minute).Sub(now))
			}
			ui.Icon(c, kit.IconUnlinked).FontSize(size).TextColor(ink).Label(locales.TasksComputerQuietMark())
		}
	})
}

func quietComputerLong(computer *heyaapi.TaskComputer, now time.Time) bool {
	return computer.QuietSince > 0 && now.Sub(time.UnixMilli(computer.QuietSince)) >= 5*time.Minute
}

// quietComputerBanners explains missing progress once per computer, above the
// scrolling task groups. Closed tasks do not keep a warning on screen.
func (a *App) quietComputerBanners(c *ui.Context, tasks []heyaapi.Task) {
	p := kit.Colors(c.Theme().Dark)
	now := a.now()
	seen := make(map[string]bool)
	for _, task := range tasks {
		computer := task.Computer
		if !taskActive(task.Status) || computer == nil || !computer.Quiet || seen[computer.Name] {
			continue
		}
		seen[computer.Name] = true
		text := locales.TasksComputerQuietBannerNoTime(computer.Name)
		ink, mark := p.Ink2, p.Ink3
		if computer.QuietSince > 0 {
			elapsed := now.UnixMilli() - computer.QuietSince
			since := elapsedText(elapsed)
			text = locales.TasksComputerQuietBanner(computer.Name, since)
			if quietComputerLong(computer, now) {
				text = locales.TasksComputerQuietBannerLong(computer.Name, since)
				ink, mark = p.Amber, p.Amber
			}
			c.After(elapsedNext(elapsed))
		}
		ui.Row(c).FillWidth().Padding(4, 8, 8, 8).Gap(6).AlignItems(ui.Start).Children(func() {
			ui.Icon(c, kit.IconUnlinked).FontSize(12).TextColor(mark).Label(locales.TasksComputerQuietMark())
			ui.Text(c, text).FontSize(kit.FontBody).LineHeight(1.35).Pretty().TextColor(ink).Grow(1).Shrink(1)
		})
	}
}

// listedComputer is where a task runs, from its row in the list, which heya
// keeps fresh (quiet comes and goes); the detail's own when it is not listed.
// machineName is the other Mac a task runs on, by the name heya's task row
// gives it; before heya says, the start of its id. Never the raw peer:<id>:
// on the task's box it pushed the chips onto a second line and the quick
// replies off the bar (「快捷按钮怎么只剩一个了」).
func machineName(tasks []heyaapi.Task, task heyaapi.Task) string {
	if computer := listedComputer(tasks, task); computer != nil && computer.Name != "" {
		return computer.Name
	}
	if id, ok := strings.CutPrefix(task.Machine, "peer:"); ok && id != "" {
		return truncateRunes(id, 8)
	}
	return task.Machine
}

// childMachine is machineName for a task's child card (看板、子任务行),
// which heya sends as the raw peer:<id> too.
func (a *App) childMachine(child heyaapi.TaskChild) string {
	return machineName(a.state.Snapshot().Tasks, heyaapi.Task{ID: child.ID, Machine: child.Machine})
}

// machineIcon is the box's mark that the task runs on another Mac: the
// terminal icon, 在 X 上跑 on hover and to VoiceOver.
func machineIcon(c *ui.Context, name string) {
	text := locales.TasksOnComputer(name)
	ui.Row(c).Padding(3, 2).Children(func() {
		ui.Icon(c, kit.IconTerminal).FontSize(11).TextColor(kit.Colors(c.Theme().Dark).Ink3).Label(text).Tooltip(text)
	})
}

func listedComputer(tasks []heyaapi.Task, task heyaapi.Task) *heyaapi.TaskComputer {
	for _, t := range tasks {
		if t.ID == task.ID {
			return t.Computer
		}
	}
	return task.Computer
}
