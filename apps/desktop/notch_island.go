package main

import (
	"os"
	"path/filepath"
	"runtime"
	"sync/atomic"
	"time"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/ui"

	"heya/apps/desktop/internal/appstate"
	"heya/apps/desktop/internal/flavor"
	"heya/apps/desktop/internal/heyaapi"
)

const (
	notchGap            = 200 // Approximate width of a MacBook camera notch, in points.
	islandCompact       = 408
	islandHover         = 520
	islandExpanded      = 560
	islandRowHeight     = 48
	islandRowGap        = 4
	islandListInset     = 14
	islandActionsHeight = 50
	islandPlanHeight    = 25
)

// Except for refreshPending, the display, window and task history belong to the UI thread.
type notchIsland struct {
	refreshPending atomic.Bool
	win            *mygo.Window
	display        mygo.Display
	bounds         mygo.Rectangle
	visible        bool
	disabled       bool
	settingsFile   string

	running     []heyaapi.Task
	recent      []taskIslandEntry
	needs       []taskIslandRow
	snapshot    appstate.Snapshot
	adviceSent  map[int64]bool
	expanded    bool
	listContent ui.Handle
}

func notchDisplay(displays []mygo.Display) (mygo.Display, bool) {
	for _, d := range displays {
		if d.Internal {
			return d, true
		}
	}
	for _, d := range displays {
		if d.Primary {
			return d, true
		}
	}
	if len(displays) > 0 {
		return displays[0], true
	}
	return mygo.Display{}, false
}

func notchBarHeight(d mygo.Display) int {
	height := d.WorkArea.Y - d.Bounds.Y
	if d.WorkArea.Height <= 0 || height <= 0 || height >= d.Bounds.Height {
		return 32
	}
	return height
}

func notchBounds(d mygo.Display, width, bodyHeight int) mygo.Rectangle {
	width = min(width, d.Bounds.Width)
	height := min(notchBarHeight(d)+bodyHeight, d.Bounds.Height/2)
	return mygo.Rectangle{X: d.Bounds.X + (d.Bounds.Width-width)/2, Y: d.Bounds.Y, Width: width, Height: height}
}

// notchEdge is the clear margin left, right and below the island inside its
// window. macOS rounds a panel's corners; the margin keeps that rounding off
// the island, whose top edge stays straight against the screen's.
const notchEdge = 16

func notchWindowBounds(island mygo.Rectangle) mygo.Rectangle {
	return mygo.Rectangle{X: island.X - notchEdge, Y: island.Y, Width: island.Width + 2*notchEdge, Height: island.Height + notchEdge}
}

func (s *notchIsland) close() {
	s.expanded = false
}

func (s *notchIsland) forget(id int64) bool {
	before := len(s.recent)
	s.recent = forgetTaskIslandEntry(s.recent, id)
	return len(s.recent) != before
}

func (s *notchIsland) observe(snapshot appstate.Snapshot, running []heyaapi.Task, order []string, now time.Time) {
	needs := taskIslandNeeds(order, snapshot)
	recent, _ := updateTaskIsland(s.running, running, snapshot.Tasks, s.recent, now)
	s.recent = keepIslandRecent(recent, s.needs, needs)
	s.running, s.needs, s.snapshot = running, needs, snapshot
	if len(s.adviceSent) > 0 {
		sent := make(map[int64]bool)
		for _, row := range needs {
			if row.offersAdvice() && s.adviceSent[row.task.ID] {
				sent[row.task.ID] = true
			}
		}
		s.adviceSent = sent
	}
}

func (s *notchIsland) rows() []taskIslandRow {
	return taskIslandRows(s.needs, s.recent, s.running)
}

func (s *notchIsland) bodyHeight(rows []taskIslandRow) int {
	height := 2*islandListInset + len(rows)*islandRowHeight + max(0, len(rows)-1)*islandRowGap
	if first := firstIslandTask(rows); first >= 0 && islandHasSteps(rows[first].task.Plan) {
		height += islandPlanHeight
	}
	for _, row := range rows {
		if row.kind == islandDone || row.offersAdvice() && !s.adviceSent[row.task.ID] {
			height += islandActionsHeight
		}
	}
	return height
}

func (a *App) loadNotchIsland() {
	if runtime.GOOS != "darwin" || !a.desktop {
		return
	}
	if home, err := os.UserHomeDir(); err == nil {
		s := &a.taskIsland
		s.settingsFile = filepath.Join(home, ".config", flavor.ConfigDir(), "task-island")
		s.disabled = !readNotchIslandSetting(s.settingsFile)
	}
}

func readNotchIslandSetting(path string) bool {
	data, _ := os.ReadFile(path)
	return string(data) != "off\n"
}

func (a *App) setNotchIslandEnabled(on bool) {
	s := &a.taskIsland
	s.disabled = !on
	if on {
		_ = os.Remove(s.settingsFile)
	} else if s.settingsFile != "" && os.MkdirAll(filepath.Dir(s.settingsFile), 0o700) == nil {
		_ = os.WriteFile(s.settingsFile, []byte("off\n"), 0o600)
	}
	a.refreshNotchIsland()
}

func (a *App) watchNotchDisplay() {
	if runtime.GOOS != "darwin" || !a.desktop {
		return
	}
	off := mygo.Screen.OnDisplaysChanged(a.refreshNotchIsland)
	mygo.App.OnWillQuit(func(*mygo.QuitEvent) { off() })
	a.refreshNotchIsland()
}

func (a *App) scheduleNotchRefresh(main *mygo.Window) {
	if runtime.GOOS != "darwin" || !a.desktop || !a.taskIsland.refreshPending.CompareAndSwap(false, true) {
		return
	}
	main.Update(func() {
		a.taskIsland.refreshPending.Store(false)
		a.refreshNotchIsland()
	})
}

func (a *App) refreshNotchIsland() {
	if runtime.GOOS != "darwin" || !a.desktop || a.quittingNow() {
		return
	}
	s := &a.taskIsland
	snapshot := a.state.Snapshot()
	_, setup := a.setupShown(snapshot)
	disallowed := a.trialExpired() || agreementNeeded() || setup || a.cloud != nil && a.cloud.session == nil
	switch snapshot.Connection {
	case appstate.Starting, appstate.Unpaired, appstate.Revoked, appstate.WaitingForOwner, appstate.Locked:
		disallowed = true
	}
	if disallowed {
		s.running, s.recent, s.needs = nil, nil, nil
		s.snapshot, s.adviceSent = appstate.Snapshot{}, nil
		s.hide()
		return
	}
	active, closed := a.splitTasks(snapshot.Tasks)
	_, active, _ = a.splitLater(active, closed)
	running, _ := splitRunning(active)
	s.observe(snapshot, running, a.askOrder(snapshot), time.Now())
	display, ok := notchDisplay(mygo.Screen.Displays())
	if s.disabled || !ok || len(s.running)+len(s.recent)+len(s.needs) == 0 {
		s.hide()
		return
	}
	displayChanged := s.display != display
	s.display = display
	if s.win == nil {
		bounds := notchWindowBounds(notchBounds(display, islandCompact, 0))
		s.win = mygo.NewWindow(mygo.WindowOptions{
			Panel: true, Frameless: true, Transparent: true, Hidden: true,
			DisableMove: true, DisableResize: true, DisableClose: true, DisableShadow: true,
			Width: bounds.Width, Height: bounds.Height, Content: ui.View(func(c *ui.Context) { a.notchIslandView(c) }),
		})
		setNotchWindowLevel(s.win)
		s.win.OnBlur(func() {
			s.close()
			s.win.Invalidate()
		})
	}
	if !s.visible || displayChanged {
		width, body := islandCompact, 0
		if s.expanded {
			width, body = islandExpanded, s.bodyHeight(s.rows())
		}
		s.place(notchBounds(display, width, body))
	}
	if !s.visible {
		s.visible = true
		s.win.ShowInactive()
	}
	s.win.Invalidate()
}

func (a *App) expireNotchIsland() {
	wasExpanded := a.taskIsland.expanded
	a.refreshNotchIsland()
	if wasExpanded && !a.taskIsland.expanded {
		a.taskIsland.dismiss()
	}
}

func (s *notchIsland) place(bounds mygo.Rectangle) {
	if s.bounds != bounds {
		s.bounds = bounds
		s.win.SetBounds(notchWindowBounds(bounds))
	}
}

func (s *notchIsland) hide() {
	s.close()
	if s.visible {
		s.visible = false
		s.win.Hide()
	}
}

func (s *notchIsland) dismiss() {
	s.close()
	if s.win != nil && s.visible && s.win.IsFocused() {
		// Ordering out releases the panel's keyboard back to the active app.
		s.win.Update(func() {
			if s.visible && !s.expanded && s.win.IsFocused() {
				s.win.Hide()
				s.win.ShowInactive()
			}
		})
	}
}
