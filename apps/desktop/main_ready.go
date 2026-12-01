package main

import (
	"context"
	"runtime"
	"time"

	"github.com/egoist/mygo"

	"heya/apps/desktop/internal/firstrun"
	"heya/apps/desktop/internal/heyacli"
)

// ready starts the App: it reads what the last run kept, makes the main
// window (and the feature's own window), then lets the state run.
func (a *App) ready() {
	a.mu.Lock()
	a.ctx, a.cancel = context.WithCancel(context.Background())
	a.mu.Unlock()
	a.loadTheme()
	a.loadAppearance()
	a.loadLanguage()
	a.loadAssistantName()
	a.loadShortcuts()
	a.loadNavWidth()
	a.loadBoardWidth()
	a.loadTaskSort()
	a.loadSidePane()
	a.loadTaskPage()
	a.loadSeat()
	a.loadDrafts()
	ctx := a.context()
	// A Heya carrying heya on a Mac without it sets heya up first, then pairs.
	if where := (heyacli.Where{}); runtime.GOOS != "windows" && firstrun.Needed(where) {
		a.personal.guide = true
		a.guide = firstrun.New(firstrun.Options{Where: where, OpenAgy: openAgyTerminal, OnChange: a.stateChanged, OnDone: func() { go a.state.Start(ctx) }})
	}
	a.loadNotchIsland()
	a.createMainWindow()
	a.watchNotchDisplay()
	// A feature the last run left in a window of its own opens there.
	a.showSideWindow()
	a.createTray()
	a.setFront(mygo.App.IsActive())
	a.startReports()
	if runtime.GOOS == "darwin" {
		go a.watchCardReminders(ctx)
	}
	go a.watchLocalSettings(ctx)
	// Week-old copies of files sent to sessions go at start as well.
	go pruneSessionFiles(a.sessionFiles, time.Now()) // file times are the wall clock
	if a.cloud != nil {
		go a.watchCloud(ctx)
		if a.cloud.session == nil {
			a.loadMethods()
		}
	}
	if a.guide != nil {
		a.guide.Begin(ctx)
		return
	}
	if a.beginWindowsSetup(ctx) {
		return
	}
	go a.state.Start(ctx)
}
