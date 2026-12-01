package main

import (
	"fmt"
	"math"
	"slices"
	"time"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/heyaapi"
	"heya/apps/desktop/internal/ui/kit"
	"heya/apps/desktop/locales"

	"github.com/egoist/mygo/ui"
)

// A lane's backups on the division page ( ④c1).

// mainBackupsSavedFor is how long the row under main's backups says they were saved.
const mainBackupsSavedFor = 5 * time.Second

// saveAgentBackups writes a lane's backups; main's go as mainBackups, and say for a moment that they were saved
// (they take effect at once: the order main's backups take over in when main goes down).
func (a *App) saveAgentBackups(page heyaapi.AgentsPage, lane string, plan heyaapi.AgentLane) {
	if lane != "main" {
		a.saveAgentLane(page, lane, plan)
		return
	}
	backups := plan.Backups
	if backups == nil {
		backups = []heyaapi.AgentPick{}
	}
	a.mainBackupsSavedAt = a.now()
	a.saveAgents(heyaapi.AgentsChange{Rev: page.Rev, MainBackups: &backups})
}

func (a *App) agentBackups(c *ui.Context, view appstate.AgentsView, snapshot appstate.Snapshot, lane, title string) {
	page := view.Page
	plan := agentLanePlan(*page, lane)
	plan.Backups = a.agentBackupsShown(lane, plan.Backups)
	// The list got shorter under a drag (changed elsewhere): the dragged row is gone, so is the drag.
	if d := a.backupDrag; d != nil && d.lane == lane && d.from >= len(plan.Backups) {
		a.backupDrag = nil
	}
	if lane == "main" && !a.mainBackupsSavedAt.IsZero() && !view.Busy && view.Error == "" {
		if left := mainBackupsSavedFor - a.now().Sub(a.mainBackupsSavedAt); left > 0 {
			kit.TeamText(c, locales.AgentsMainBackupsSaved())
			c.After(left)
		}
	}
	p := kit.Colors(c.Theme().Dark)
	// "Self" takes no backups.
	if len(plan.Backups) == 0 && plan.Primary.Kind == "self" {
		return
	}
	// The backups always show, numbered in the order they take over; no fold, so 添加备用 is said once.
	if len(plan.Backups) > 0 {
		ui.Text(c, locales.AgentsBackups(len(plan.Backups))).FontSize(kit.FontCaption).TextColor(p.Ink3).Padding(4, 0, 0, 0)
		ui.Column(c).FillWidth().Radius(kit.RadiusBox).Border(1, p.Line).Clip().Children(func() {
			for i, pick := range plan.Backups {
				a.agentBackupRow(c, view, snapshot, plan, lane, title, i, pick)
			}
		})
	}
	if plan.Primary.Kind == "self" {
		kit.TeamText(c, locales.AgentsSelfNote())
		return
	}
	if view.Busy {
		return
	}
	open := a.agentMenu("backup:" + lane)
	a.addBackupButton(c, locales.AgentsShowBackups(title), open, func() {
		used := func(pick heyaapi.AgentPick) bool {
			return slices.Contains(plan.Backups, pick) || plan.Primary.Pick != nil && *plan.Primary.Pick == pick
		}
		a.agentPickSteps(c, *page, snapshot, "backup:"+lane, heyaapi.AgentPick{}, open, used, view.Busy, func(pick heyaapi.AgentPick) {
			next := plan
			next.Backups = append(slices.Clone(plan.Backups), pick)
			a.saveAgentBackups(*page, lane, next)
		})
	})
	a.closeAgentBrowse("backup:"+lane, *open)
}

// Lucide's grip-vertical, chevron-down and trash-2 (ISC): a backup's handle and delete button, a dropdown's mark.
var (
	iconGrip        = kit.Svg(`<circle cx="9" cy="5" r="1"/><circle cx="9" cy="12" r="1"/><circle cx="9" cy="19" r="1"/><circle cx="15" cy="5" r="1"/><circle cx="15" cy="12" r="1"/><circle cx="15" cy="19" r="1"/>`)
	iconChevronDown = kit.Svg(`<path d="m6 9 6 6 6-6"/>`)
	iconTrash       = kit.Svg(`<path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>`)
)

// backupDrag is a backup row under the pointer: its lane, where it was, how far it went and a row's height.
type backupDrag struct {
	lane       string
	from       int
	dy, stride float32
}

// target is where the dragged row lands if let go now: the slot its middle is over.
func (d *backupDrag) target(count int) int {
	return min(max(d.from+int(math.Round(float64(d.dy/d.stride))), 0), count-1)
}

// backupOrder is a lane's order as dropped, shown until the page says it back (or a while passes without).
type backupOrder struct {
	picks []heyaapi.AgentPick
	at    time.Time
}

// backupOrderFor is how long a dropped order shows without the page saying it back.
const backupOrderFor = 3 * time.Second

// agentBackupsShown is a lane's backups in the order to show: one just dropped while it is being saved.
func (a *App) agentBackupsShown(lane string, saved []heyaapi.AgentPick) []heyaapi.AgentPick {
	order, ok := a.backupOrder[lane]
	if !ok {
		return saved
	}
	if slices.Equal(order.picks, saved) || len(order.picks) != len(saved) || a.now().Sub(order.at) > backupOrderFor {
		delete(a.backupOrder, lane)
		return saved
	}
	return order.picks
}

// moveAgentBackup saves the lane with backup from moved to to, showing that order at once.
func (a *App) moveAgentBackup(page heyaapi.AgentsPage, lane string, plan heyaapi.AgentLane, from, to int) {
	if from == to || to < 0 || to >= len(plan.Backups) {
		return
	}
	next := plan
	next.Backups = slices.Clone(plan.Backups)
	pick := next.Backups[from]
	next.Backups = slices.Insert(slices.Delete(next.Backups, from, from+1), to, pick)
	if a.backupOrder == nil {
		a.backupOrder = map[string]backupOrder{}
	}
	a.backupOrder[lane] = backupOrder{next.Backups, a.now()}
	a.saveAgentBackups(page, lane, next)
}

// agentBackupRow is one backup: a grip, its number, its name with what is worth knowing under it, and
// delete. The row is dragged up or down to reorder;
// its right-click menu moves it up or down too, for the keyboard and VoiceOver.
func (a *App) agentBackupRow(c *ui.Context, view appstate.AgentsView, snapshot appstate.Snapshot, plan heyaapi.AgentLane, lane, title string, i int, pick heyaapi.AgentPick) {
	p, page := kit.Colors(c.Theme().Dark), view.Page
	count := len(plan.Backups)
	// A row is its line above (none on the first) and its content, on the group's tint, so it moves as one.
	row := ui.Column(c).FillWidth().Background(p.Card.Mix(p.Card2, 0.5))
	drag := a.backupDrag
	mine := drag != nil && drag.lane == lane && drag.from == i
	number := i + 1 // the number shown: where the row lands if the drag ends now
	switch {
	case mine:
		number = drag.target(count) + 1
		// The dragged row follows the pointer, lifted over the others.
		row.Translate(0, drag.dy).ZIndex(1).Background(p.Card).Shadow(0, 6, 18, 0, kit.ShadowColor(p, 0.18)).Radius(kit.RadiusControl)
	case drag != nil && drag.lane == lane:
		// The rows between where it was and where it would land make room for it.
		if to := drag.target(count); drag.from < i && i <= to {
			row.Translate(0, -drag.stride)
			number = i
		} else if to <= i && i < drag.from {
			row.Translate(0, drag.stride)
			number = i + 2
		}
	}
	if !view.Busy && count > 1 {
		row.Cursor(ui.CursorGrab)
		if mine {
			row.Cursor(ui.CursorGrabbing)
		}
		if _, dy, ok := row.Dragged(); ok {
			if drag == nil || !mine {
				drag = &backupDrag{lane: lane, from: i, stride: row.LayoutBounds().H + 1}
			}
			drag.dy += dy
			a.backupDrag = drag
		}
		if _, _, ok := row.DragEnded(); ok && mine {
			a.backupDrag = nil
			a.moveAgentBackup(*page, lane, plan, i, drag.target(count))
		}
		if mine && !row.Pressed() {
			a.backupDrag = nil // let go without a drag ending: a click, or the press lost
		}
		row.ContextMenu(func(m *ui.Menu) {
			if m.Item(locales.AgentsBackupAction(title, i+1, locales.AgentsUp())).Disabled(i == 0).Chosen() {
				a.moveAgentBackup(*page, lane, plan, i, i-1)
			}
			if m.Item(locales.AgentsBackupAction(title, i+1, locales.AgentsDown())).Disabled(i == count-1).Chosen() {
				a.moveAgentBackup(*page, lane, plan, i, i+1)
			}
		})
	}
	row.Children(func() {
		if i > 0 {
			ui.Box(c).FillWidth().Height(1).Shrink(0).Background(p.Line)
		}
		ui.Row(c).Gap(8).Padding(6, 6, 6, 4).AlignItems(ui.Center).FillWidth().Children(func() { a.agentBackupRowBody(c, view, snapshot, plan, lane, title, i, number, pick) })
	})
}

// agentBackupRowBody is a backup row's content: grip, number, name and notes, delete.
func (a *App) agentBackupRowBody(c *ui.Context, view appstate.AgentsView, snapshot appstate.Snapshot, plan heyaapi.AgentLane, lane, title string, i, number int, pick heyaapi.AgentPick) {
	p, page, count := kit.Colors(c.Theme().Dark), view.Page, len(plan.Backups)
	{
		grip := p.Ink3.Alpha(0.55)
		if count < 2 {
			grip = ui.Color{} // nothing to reorder: the grip's room stays so the rows line up
		}
		ui.Icon(c, iconGrip).FontSize(14).TextColor(grip).Shrink(0)
		ui.Box(c).Size(20, 20).Radius(10).Shrink(0).Background(p.Card).Border(1, p.ButtonLine).Children(func() {
			ui.Text(c, fmt.Sprint(number)).FontSize(kit.FontCaption).TextColor(p.Ink2).Margin(ui.Auto)
		})
		ui.Column(c).Grow(1).Shrink(1).MinWidth(0).Gap(2).Children(func() {
			ui.Text(c, agentPickLabel(*page, pick)).FontSize(kit.FontBody).TextColor(p.Ink).Wrap()
			// A paused backup stays in the list and is skipped while paused: said here, not as a refusal.
			if agentPickPaused(*page, pick) {
				ui.Text(c, locales.AgentsBackupPaused()).FontSize(kit.FontCaption).TextColor(p.Amber)
			}
			if lane == "check" && checkSameMaker(*page, snapshot, pick) {
				ui.Text(c, checkSameMakerNote(*page)).FontSize(kit.FontCaption).TextColor(p.Ink3).LineHeight(1.4).Pretty()
			}
		})
		label := locales.CommonDelete()
		button := ui.ButtonBase(c).Size(26, 26).Shrink(0).Radius(kit.RadiusControl).Tooltip(label).
			Label(locales.AgentsBackupAction(title, i+1, label)).Disabled(view.Busy)
		color := p.Danger // red, as every 删除
		if button.Hovered() {
			button.Background(p.Hover)
		}
		button.Children(func() { ui.Icon(c, iconTrash).FontSize(14).TextColor(color).Margin(ui.Auto) })
		if kit.PressFeedback(c, button).Clicked() {
			next := plan
			next.Backups = slices.Delete(slices.Clone(plan.Backups), i, i+1)
			delete(a.backupOrder, lane)
			a.saveAgentBackups(*page, lane, next)
		}
	}
}

// addBackupButton is ＋ 添加备用 ⌄: framed like a button, as wide as its words, opening the add menu.
func (a *App) addBackupButton(c *ui.Context, label string, open *bool, items func()) {
	p := kit.Colors(c.Theme().Dark)
	// The page scrolls this frame, not the button, to its top: 12 above the
	// button, so the button stops clear of the page's head line ( 细节普查:
	// 「添加备用」被页头分隔线压掉一截). Its negative margin keeps the layout.
	frame := ui.Column(c).AlignSelf(ui.Start).Padding(12, 0, 0, 0).Margin(-12, 0, 0, 0)
	frame.Children(func() {
		button := ui.ButtonBase(c).Padding(4, 10, 4, 8).Radius(kit.RadiusControl).
			Border(1, p.ButtonLine).Label(label).Tooltip(label)
		if *open || button.Hovered() {
			button.Background(p.Card2)
		}
		button.Children(func() {
			ui.Row(c).Gap(5).AlignItems(ui.Center).Children(func() {
				ui.Icon(c, kit.IconPlus).FontSize(13).TextColor(p.Ink2)
				ui.Text(c, locales.AgentsAddBackup()).FontSize(kit.FontBody).TextColor(p.Ink)
				ui.Icon(c, iconChevronDown).FontSize(12).TextColor(p.Ink3)
			})
		})
		if kit.PressFeedback(c, button).Clicked() {
			toggleAgentMenu(c, button, frame, open)
		}
		a.agentMenuPanel(c, button, open, 220, items)
	})
}

// agentMenuMin is the least room a division menu opens in under its button; with less it opens above
// (only where the page can't scroll its button up: toggleAgentMenu scrolls it first).
const agentMenuMin = agentMenuChrome + 100

// toggleAgentMenu opens or closes a division menu from its button. Opening with less room under the button
// than the whole menu, it scrolls the page to bring the button up, so the menu opens under it and covers
// nothing above.
func toggleAgentMenu(c *ui.Context, anchor, scrolled ui.Element, open *bool) {
	*open = !*open
	if !*open {
		return
	}
	_, height := c.Size()
	at := anchor.LayoutBounds()
	if height-(at.Y+at.H) < agentMenuChrome+pickerListH+24 {
		scrolled.ScrollIntoView(ui.ScrollIntoViewOptions{Block: ui.ScrollStart})
	}
}

// agentMenuChrome is the menu's height beside its model list: the heading, the search, the rules,
// the lines for tools not signed in and an API key, and the panel's padding.
const agentMenuChrome = 170

// agentMenuPanel is a division menu under anchor, never taller than the room below it, so it opens there
// instead of flying up over the lane and past the window's top: the shared
// picker's model list gets shorter to fit, one scroll and nothing cut off. With less than agentMenuMin below,
// it opens above, fitted the same way.
func (a *App) agentMenuPanel(c *ui.Context, anchor ui.Element, open *bool, minWidth float32, items func()) {
	p := kit.Colors(c.Theme().Dark)
	_, height := c.Size()
	at := anchor.LayoutBounds()
	const gap = 6 + 12 // the panel's margin from its button, and from the window's edge
	room := height - (at.Y + at.H) - gap
	if room < agentMenuMin {
		room = max(room, at.Y-gap)
	}
	ui.PopoverBase(c, anchor, open, func(panel ui.Element) {
		panel.Margin(6, 0, 0, 0).Padding(5).Radius(kit.RadiusBox).Background(p.Card).Border(1, p.Line).
			Shadow(0, 8, 24, 0, kit.ShadowColor(p, 0.16)).MinWidth(minWidth).MaxHeight(room)
		a.agentMenuListH = min(max(room-agentMenuChrome, 120), pickerListH)
		ui.Column(c).FillWidth().Children(items)
		a.agentMenuListH = 0
	})
}
