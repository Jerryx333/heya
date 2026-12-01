package main

import (
	"context"
	"github.com/egoist/mygo/ui"
	"heya/apps/desktop/internal/heyaapi"
	"time"
)

const selToday = "today"

type todayHost struct{ a *App }

func (h todayHost) Now() time.Time           { return h.a.now() }
func (h todayHost) Context() context.Context { return h.a.context() }
func (h todayHost) Run(work func())          { h.a.run(work) }
func (h todayHost) Update(apply func())      { h.a.uiUpdate(apply) }
func (h todayHost) ReadToday(ctx context.Context) (heyaapi.TodayView, error) {
	return h.a.state.ReadToday(ctx)
}
func (a *App) todayPane(c *ui.Context) { a.today.View(c, !a.terminalHidden, pageSide) }
func (a *App) selectToday() {
	a.needsReport = 0
	defer a.updateTray()
	a.state.ShowTerminal("")
	a.clearTaskTerminalError()
	a.sel, a.selCard, a.cardFocusKey, a.arrowed = selToday, "", "", false
	a.state.CloseTaskView()
	a.today.Enter()
}

func (a *App) activateToday() {
	if a.sel == selToday {
		a.today.Activate()
		if win := a.mainWindow(); win != nil {
			win.Invalidate()
		}
	}
}
